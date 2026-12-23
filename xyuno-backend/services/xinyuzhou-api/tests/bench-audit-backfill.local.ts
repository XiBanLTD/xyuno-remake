// Local-only benchmark of the offline backfill command (requirement 14, task 19.4) on RECORDS audit records (default 1,000,000).
// One seeded database (records written in time order over 30 days, as a table fills up in production, with session_replication_role=replica, so nothing is queued and the command has to scan everything) is
// cloned three times; the command (src/runtime/audit-dashboard-maintenance.ts backfill, a child process) then runs
//   A: to the end;
//   B: stopped by SIGINT after INTERRUPT_AT projected records (default RECORDS/2) and started again; the extra cost of the resume is B minus A;
//   C: together with the online projector of Business_Admin (DashboardProjector.tick every second with the busy budget, then DashboardRollup.run),
//      in this process, as in requirement 14.7.
// After each run it fingerprints the projection rows and the pre-aggregation (hours before the seed time, all of them settled), so the three
// results can be compared with A: B and C must equal A (requirements 14.4, 14.7). Results go to .runtime/backfill-bench/.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 RECORDS=1000000 node --import tsx tests/bench-audit-backfill.local.ts
// PREQUEUE=1 queues every record and marks the backfill complete in the seed database before it is cloned, so the command only projects and
// builds: the scan of a table of 10,000,000 records does not finish in a useful time (tests/bench-audit-records.local.ts, ROLLUP=1, times one scan
// page at several depths). Each clone is dropped as soon as it has been fingerprinted, so only the seed and one clone exist at a time.
import {mkdirSync,writeFileSync} from 'node:fs';
import {cpus,loadavg,totalmem} from 'node:os';
import assert from 'node:assert/strict';
import pg from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {runBackfillCli} from './helpers/audit-backfill-cli.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PROJECTOR_VERSION} from '../src/data/security-audit/dashboard-index.js';
import {PgDashboardIndexStore} from '../src/data/security-audit/dashboard-index-store.js';
import {PgDashboardRollupStore} from '../src/data/security-audit/dashboard-rollup-store.js';
import {DashboardProjector,PROJECTOR_BUSY_MAX_RECORDS} from '../src/business/security-audit/dashboard-projector.js';
import {DashboardRollup,ROLLUP_BUSY_BUDGET_MS} from '../src/business/security-audit/dashboard-rollup.js';
const PREQUEUE=process.env.PREQUEUE==='1';
const N=Number(process.env.RECORDS??1000000),SEED_BATCH=Number(process.env.SEED_BATCH??500000),INTERRUPT_AT=Number(process.env.INTERRUPT_AT??Math.floor(N/2));
const log=(...a:unknown[])=>console.log(new Date().toISOString().slice(11,19),...a);
const T0=new Date(),cutoff=new Date(Math.floor(T0.getTime()/3600e3)*3600e3).toISOString();
const median=(t:number[])=>[...t].sort((a,b)=>a-b)[Math.floor(t.length/2)]!;
const dbSize=async(manager:pg.Client,name:string)=>Number((await manager.query('SELECT round(pg_database_size($1)/1048576.0) mb',[name])).rows[0].mb);
const seedSql=`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
    SELECT 'r'||g,'d'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,$3::timestamptz-make_interval(secs=>((${N}-g)*2592000.0/${N})::float8),
      CASE WHEN g%3=0 THEN 'R'||(1+g%4) WHEN g%3=1 THEN (ARRAY['high','medium','low','none'])[g%4+1] END,
      CASE WHEN g%5=0 THEN 'porn,abuse' END,'pass',repeat('内容',40),'{"Labels":[]}',
      jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' WHEN g%7=0 THEN 'frozen_work_moderation' ELSE 'cloud_sync' END,
        'direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','model_id','m'||(g%3),'model_version','v1',
        'policy_ref','p'||(g%2),'policy_version','1','request_id','q'||g,'extra',repeat('x',400)),
      'a'||(g%500),'t'||(g%4)
    FROM generate_series($1::bigint,$2::bigint) g`;
// Order-independent fingerprints (sum of per-row hashes) of the projection and of the settled part of the pre-aggregation.
async function fingerprint(db:Database){
  const one=async(sql:string,params:unknown[]=[])=>(await db.query<Record<string,string>>(sql,params)).rows[0]!;
  const index=await one(`SELECT count(*) n,sum(hashtextextended(t::text,0)::numeric) h FROM business_archive.security_audit_dashboard_index t`);
  const rollup=await one(`SELECT count(*) n,sum(hashtextextended(t::text,0)::numeric) h FROM business_archive.security_audit_dashboard_rollup t WHERE hour<$1`,[cutoff]);
  const users=await one(`SELECT count(*) n,sum(hashtextextended(t::text,0)::numeric) h FROM business_archive.security_audit_dashboard_rollup_users t WHERE hour<$1`,[cutoff]);
  const hours=await one(`SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours WHERE hour<$1`,[cutoff]);
  const queue=await one(`SELECT count(*) n FROM business_archive.security_audit_dashboard_queue`);
  const state=await one(`SELECT projector_version::text v,backfill_target::text target,coalesce(backfill_cursor::text,'') cursor FROM business_archive.security_audit_dashboard_state`);
  return {index:index.n+':'+index.h,rollup:rollup.n+':'+rollup.h,users:users.n+':'+users.h,hours:hours.n,queue:queue.n,state:state.v+'/'+state.target+'/'+state.cursor};
}
const manager=new pg.Client({host:'127.0.0.1',port:5432,database:'postgres'});
await manager.connect();
const report:Record<string,unknown>={records:N,interrupt_at:INTERRUPT_AT,machine:{cpus:cpus().length,memoryGiB:+(totalmem()/2**30).toFixed(0),loadavgAtStart:loadavg().map(v=>+v.toFixed(1))}};
const seedDb=await localCaseDatabase(),clones:Awaited<ReturnType<typeof localCaseDatabase>>[]=[];
try{
  {
    const db=new Database(seedDb.config,'public');
    await migrateCaseSchema(db);
    const s=performance.now();
    for(let from=1;from<=N;from+=SEED_BATCH)await db.transaction(async client=>{
      await client.query('SET LOCAL session_replication_role=replica');
      await client.query(seedSql,[from,Math.min(from+SEED_BATCH-1,N),T0.toISOString()]);
    });
    await db.query('VACUUM (ANALYZE) business_archive.security_audit_records');
    if(PREQUEUE){
      for(let from=1;from<=N;from+=SEED_BATCH)
        await db.query(`INSERT INTO business_archive.security_audit_dashboard_queue(record_id) SELECT 'r'||g FROM generate_series($1::bigint,$2::bigint) g ON CONFLICT DO NOTHING`,[from,Math.min(from+SEED_BATCH-1,N)]);
      await db.query('UPDATE business_archive.security_audit_dashboard_state SET projector_version=$1,backfill_target=$1,backfill_cursor_time=NULL,backfill_cursor_id=NULL WHERE singleton',[PROJECTOR_VERSION]);
      await db.query('VACUUM (ANALYZE) business_archive.security_audit_dashboard_queue');
    }
    await db.close();
    report.seed_s=+((performance.now()-s)/1000).toFixed(1);
    log('seeded',N,'records in',report.seed_s,'s');
  }
  await manager.query(`ALTER DATABASE ${seedDb.config.database} WITH ALLOW_CONNECTIONS false`);
  const clone=async()=>{const c=await localCaseDatabase(seedDb.config.database);clones.push(c);return c;};
  const record=async(name:string,c:Awaited<ReturnType<typeof localCaseDatabase>>)=>{
    const db=new Database(c.config,'public'),f=await fingerprint(db);await db.close();
    report[name+'_fingerprint']={...f,db_mb:await dbSize(manager,c.config.database)};
    await c.close();clones.splice(clones.indexOf(c),1);
    return f;
  };
  const summary=(run:Awaited<ReturnType<typeof runBackfillCli>>)=>{
    const done=run.lines.find(line=>line.event==='audit_dashboard_backfill_done') as Record<string,number>|undefined;
    return {exit:run.exitCode,wall_s:+(run.wallMs/1000).toFixed(1),projection_s:run.projectionMs===null?null:+(run.projectionMs/1000).toFixed(1),
      rollup_s:run.rollupMs===null?null:+(run.rollupMs/1000).toFixed(1),...(done?{scanned:done.scanned,enqueued:done.enqueued,projected:done.projected,rollup_hours:done.rollup_hours}:{}),
      ...(run.signalAtMs===undefined?{}:{signal_at_s:+(run.signalAtMs/1000).toFixed(1),stop_ms:Math.round(run.stopMs!)})};
  };
  // A: to the end.
  const a=await clone();
  const runA=await runBackfillCli(a.config);assert.equal(runA.exitCode,0);
  const rates=runA.lines.filter(line=>line.event==='audit_dashboard_backfill_progress').map(line=>Number(line.rate_per_s));
  report.A={...summary(runA),projection_rows_per_s:Math.round(N/(runA.projectionMs!/1000)),progress_rate_per_s:{median:median(rates),min:Math.min(...rates),max:Math.max(...rates),lines:rates.length}};
  log('A',JSON.stringify(report.A));
  const fa=await record('A',a);log('A fingerprint',JSON.stringify(fa));
  // B: interrupted and resumed.
  const b=await clone();
  const first=await runBackfillCli(b.config,{interruptAtProjected:INTERRUPT_AT});assert.equal(first.exitCode,130);
  const stop=first.lines.find(line=>line.event==='audit_dashboard_backfill_interrupted') as Record<string,unknown>;
  const second=await runBackfillCli(b.config);assert.equal(second.exitCode,0);
  const firstProgress=second.lines.find(line=>line.event==='audit_dashboard_backfill_progress');
  report.B={interrupted:{...summary(first),stopped_scanned:stop.scanned,stopped_projected:stop.projected,covered_from:stop.covered_from},resumed:{...summary(second),first_progress_projected:firstProgress?.projected},
    total_wall_s:+((first.wallMs+second.wallMs)/1000).toFixed(1),extra_over_A_s:+((first.wallMs+second.wallMs-runA.wallMs)/1000).toFixed(1),
    extra_over_A_percent:+(((first.wallMs+second.wallMs)/runA.wallMs-1)*100).toFixed(1)};
  log('B',JSON.stringify(report.B));
  const fb=await record('B',b);
  assert.deepStrictEqual(fb,fa,'interrupted and resumed run equals the uninterrupted run');
  // C: together with the online projector.
  const c=await clone();
  const online=new Database(c.config,'public'),projector=new DashboardProjector(new PgDashboardIndexStore(online)),rollup=new DashboardRollup(new PgDashboardRollupStore(online));
  const stats={ticks:0,claimed:0,written:0,rollupHours:0,errors:0};
  let running:Promise<void>|undefined,stopped=false;
  const timer=setInterval(()=>{
    if(running||stopped)return;
    running=(async()=>{
      try{
        const run=await projector.tick({maxRecords:PROJECTOR_BUSY_MAX_RECORDS,keepGoing:()=>true});
        stats.ticks++;stats.claimed+=run.claimed;stats.written+=run.written;
        stats.rollupHours+=(await rollup.run(ROLLUP_BUSY_BUDGET_MS)).built;
      }catch(e){if(!stats.errors++)console.error('online projector error',e);}
    })().finally(()=>{running=undefined;});
  },1000);
  const runC=await runBackfillCli(c.config);
  stopped=true;clearInterval(timer);await running;
  // Whatever the online projector claimed last is committed; finish what is left the same way the command does.
  assert.equal(runC.exitCode,0);
  const done=runC.lines.find(line=>line.event==='audit_dashboard_backfill_done') as Record<string,number>;
  report.C={...summary(runC),online:{...stats,written_share_percent:+(stats.written/N*100).toFixed(1)},command_projected_share_percent:+(done.projected/N*100).toFixed(1),
    projected_sum:done.projected+stats.written,
    wall_vs_A_percent:+((runC.wallMs/runA.wallMs-1)*100).toFixed(1)};
  log('C',JSON.stringify(report.C));
  await online.close();
  const fc=await record('C',c);
  assert.deepStrictEqual(fc,fa,'run with the online projector equals the uninterrupted run');
  report.projected_once=done.projected+stats.written===N;
  report.equal=true;
  mkdirSync(new URL('../../../../.runtime/backfill-bench/',import.meta.url),{recursive:true});
  writeFileSync(new URL(`../../../../.runtime/backfill-bench/backfill-${N}.json`,import.meta.url),JSON.stringify(report,null,1));
  console.log(JSON.stringify(report,null,1));
}finally{
  for(const c of clones)await c.close().catch(e=>console.error('drop clone',e));
  await manager.query(`ALTER DATABASE ${seedDb.config.database} WITH ALLOW_CONNECTIONS true`).catch(()=>undefined);
  await seedDb.close();await manager.end();
}
