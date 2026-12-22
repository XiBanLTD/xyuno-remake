// Local-only capacity test for migration 0043 (audit raw must be a JSON object; loopback PG only).
// Seeds ROWS audit records (default 10,000,000) with the record statement of bench-retention.local.ts: spread over 181 days, ~1 KB each,
// all raw values objects. The seeding session runs with session_replication_role=replica, so the triggers do not write the metric facts,
// the dashboard queue or the revision bump: 0043 reads only security_audit_records, and the other tables would cost disk and time only.
// Then, on the migrated database with the 0043 constraint dropped, it measures with the statements of the shipped SQL file:
//   check-alone       the DO block (violation count), no other session
//   check-alone-2     the same again (cache effect)
//   add-alone         ALTER TABLE ... ADD CONSTRAINT (ACCESS EXCLUSIVE for the whole scan), no other session
//   check-writer      the DO block while another connection inserts one record at a time in a loop
//   add-writer        ADD CONSTRAINT while the same writer runs: the writer's longest insert is the lock wait
//   notvalid          ADD CONSTRAINT ... NOT VALID (the P13 alternative, step 1)
//   validate-writer   VALIDATE CONSTRAINT while the writer runs (P13 alternative, step 2)
//   migrate           the real migrateCaseSchema (advisory lock, DO block, ALTER, version row), no other session
// Everything is created in a temporary database that is dropped at the end.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 ROWS=10000000 node --import tsx tests/bench-audit-raw-object.local.ts
import assert from 'node:assert/strict';
import {readFileSync,statfsSync} from 'node:fs';
import {cpus,loadavg,totalmem} from 'node:os';
import pg from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
const num=(name:string,fallback:number)=>Number(process.env[name]??fallback);
const ROWS=num('ROWS',10_000_000),SEED_BATCH=num('SEED_BATCH',500_000),SPAN_DAYS=181,MIN_FREE_GB=num('MIN_FREE_GB',8);
const WRITER_PAUSE_MS=num('WRITER_PAUSE_MS',2);
const sql=readFileSync(new URL('../backend/migrations/business/0043-audit-raw-object.sql',import.meta.url),'utf8');
const split=sql.indexOf('END $$;')+'END $$;'.length;
const CHECK=sql.slice(0,split),ADD=sql.slice(split).trim();
assert.match(ADD,/^ALTER TABLE business_archive\.security_audit_records\s+ADD CONSTRAINT security_audit_records_raw_object CHECK/);
const NOT_VALID=ADD.replace(/;$/,' NOT VALID;');
const VALIDATE='ALTER TABLE business_archive.security_audit_records VALIDATE CONSTRAINT security_audit_records_raw_object';
const DROP='ALTER TABLE business_archive.security_audit_records DROP CONSTRAINT IF EXISTS security_audit_records_raw_object';
const freeGb=()=>{const s=statfsSync('/System/Volumes/Data');return Number(s.bavail)*s.bsize/2**30;};
const log=(...a:unknown[])=>console.log(new Date().toISOString().slice(11,19),...a);
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const summary:Record<string,unknown>={};
const pgc=await localCaseDatabase();
const admin=new Database({...pgc.config,max:2},'public');
const seed=new pg.Client(pgc.config);
const writerClient=new pg.Client(pgc.config);
const timed=async<T>(fn:()=>Promise<T>)=>{const s=performance.now();const value=await fn();return {value,ms:performance.now()-s};};
async function withWriter<T>(fn:()=>Promise<T>){
  const latencies:{start:number;ms:number}[]=[];let stop=false,n=0;const origin=performance.now();
  const loop=(async()=>{while(!stop){const s=performance.now();
    await writerClient.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw)
      VALUES($1,$1,'query_security_check_pro',now(),'{}'::jsonb)`,['w'+Date.now()+'-'+(n++)]);
    latencies.push({start:s-origin,ms:performance.now()-s});await sleep(WRITER_PAUSE_MS);}})();
  await sleep(1000);                                     // baseline before the statement starts
  const run=await timed(fn);
  await sleep(500);stop=true;await loop;
  const slow=latencies.filter(l=>l.ms>100);
  return {...run,writer:{inserts:latencies.length,maxMs:+Math.max(...latencies.map(l=>l.ms)).toFixed(0),over100ms:slow.length,
    totalBlockedMs:+slow.reduce((a,l)=>a+l.ms,0).toFixed(0),medianMs:+latencies.map(l=>l.ms).sort((a,b)=>a-b)[Math.floor(latencies.length/2)]!.toFixed(1)}};
}
const results:Record<string,unknown>={};
const record=(name:string,r:{ms:number;writer?:unknown})=>{results[name]={seconds:+(r.ms/1000).toFixed(1),...(r.writer?{writer:r.writer}:{})};log(name,JSON.stringify(results[name]));};
try{
  await migrateCaseSchema(admin);
  await seed.connect();await writerClient.connect();
  await seed.query("SET session_replication_role=replica");
  await seed.query('SET statement_timeout=0');
  const {rows:[env]}=await seed.query(`SELECT current_setting('server_version') pg,current_setting('shared_buffers') shared_buffers,current_setting('max_wal_size') max_wal_size,
    current_setting('synchronous_commit') synchronous_commit,current_setting('is_superuser') su`);
  summary.environment={...env,cpus:cpus().length,model:cpus()[0]?.model,memGiB:+(totalmem()/2**30).toFixed(1),load_at_start:loadavg().map(x=>+x.toFixed(2)),node:process.version,freeDiskGiB:+freeGb().toFixed(1)};
  log('environment',JSON.stringify(summary.environment));
  assert.equal(env.su,'on','session_replication_role needs a superuser; the seed would otherwise run all triggers');
  const anchor=Math.floor(Date.now()/1000),t0=performance.now();
  for(let lo=1;lo<=ROWS;lo+=SEED_BATCH){
    const hi=Math.min(ROWS,lo+SEED_BATCH-1),s=performance.now();
    if(freeGb()<MIN_FREE_GB)throw new Error(`Free disk ${freeGb().toFixed(1)} GiB below ${MIN_FREE_GB} GiB after ${lo-1} records`);
    await seed.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
      SELECT 'r'||g,'d'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,
        to_timestamp($3::double precision-($4::bigint-g)*($5::double precision*86400)/$4::bigint),
        CASE WHEN g%3=0 THEN 'R'||(1+g%4) WHEN g%3=1 THEN (ARRAY['high','medium','low','none'])[g%4+1] END,
        CASE WHEN g%5=0 THEN 'porn,abuse' END,'pass',repeat('内容',40),'{"Labels":[]}',
        jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' WHEN g%7=0 THEN 'frozen_work_moderation' ELSE 'cloud_sync' END,
          'direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','model_id','m'||(g%3),'model_version','v1',
          'policy_ref','p'||(g%2),'policy_version','1','request_id','q'||g,'extra',repeat('x',400)),
        'a'||(g%500),'t'||(g%4)
      FROM generate_series($1::bigint,$2::bigint) g`,[lo,hi,anchor,ROWS,SPAN_DAYS]);
    log(`seeded ${hi}/${ROWS} (${((performance.now()-s)/1000).toFixed(1)} s), free disk ${freeGb().toFixed(1)} GiB`);
  }
  summary.seedSeconds=+((performance.now()-t0)/1000).toFixed(0);
  await seed.query("SET session_replication_role=DEFAULT");
  log('vacuum analyze');
  const v=await timed(()=>seed.query('VACUUM (ANALYZE) business_archive.security_audit_records'));
  await seed.query('CHECKPOINT');
  const size=(await seed.query(`SELECT count(*)::text n,(SELECT pg_table_size('business_archive.security_audit_records'))::text heap,
    (SELECT pg_total_relation_size('business_archive.security_audit_records'))::text total FROM business_archive.security_audit_records`)).rows[0];
  summary.table={rows:Number(size.n),tableGB:+(Number(size.heap)/2**30).toFixed(2),totalGB:+(Number(size.total)/2**30).toFixed(2),vacuumSeconds:+(v.ms/1000).toFixed(0)};
  log('table',JSON.stringify(summary.table));
  assert.equal(summary.table&&(summary.table as {rows:number}).rows,ROWS);
  await seed.query(DROP);await seed.query('DELETE FROM business_archive.migrations WHERE version=43');
  // ---- measurements ----
  record('check-alone',await timed(()=>seed.query(CHECK)));
  record('check-alone-2',await timed(()=>seed.query(CHECK)));
  record('add-alone',await timed(()=>seed.query(ADD)));
  await seed.query(DROP);
  record('check-writer',await withWriter(()=>seed.query(CHECK)));
  record('add-writer',await withWriter(()=>seed.query(ADD)));
  await seed.query(DROP);
  record('notvalid',await timed(()=>seed.query(NOT_VALID)));
  record('validate-writer',await withWriter(()=>seed.query(VALIDATE)));
  await seed.query(DROP);
  record('migrate',await timed(()=>migrateCaseSchema(admin)));
  const final=(await seed.query(`SELECT (SELECT count(*) FROM pg_constraint WHERE conname='security_audit_records_raw_object')::int c,(SELECT max(version) FROM business_archive.migrations) v`)).rows[0];
  assert.deepEqual(final,{c:1,v:43});
  summary.results=results;
  console.log('SUMMARY '+JSON.stringify(summary,null,1));
}finally{
  await seed.end().catch(()=>{});await writerClient.end().catch(()=>{});await admin.close().catch(()=>{});await pgc.close();
  log('temporary database dropped');
}
