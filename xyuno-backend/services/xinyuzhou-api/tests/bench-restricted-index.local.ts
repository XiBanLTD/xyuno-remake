// Local-only check for the R4 restricted-review partial index (loopback PG only).
// Seeds routed evidence for every round (0.5% R4) and times the work-order reads that exclude R4 rounds,
// with the migrated index and after dropping it.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 ORDERS=20000 node --import tsx tests/bench-restricted-index.local.ts
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PgWorkflowStore} from '../src/data/cases/workflows.js';
const N=Number(process.env.ORDERS??20000),reviewers=Array.from({length:50},(_,i)=>'r'+i);
// SERIAL=1 disables parallel workers so timings compare CPU work rather than parallel speedup.
const pg=await localCaseDatabase(),db=new Database(process.env.SERIAL?{...pg.config,options:"-c max_parallel_workers_per_gather=0"}:pg.config,"public");
try{
  await migrateCaseSchema(db);
  const config=JSON.stringify({name:'flow',reviewers,actions:['publish'],reasons:[]});
  await db.query(`INSERT INTO business_archive.workflows(id,tenant_id,domain,source,enabled,version,draft,published) VALUES('wf','shop','review','publication',true,1,$1,$1)`,[config]);
  await db.query(`INSERT INTO business_archive.workflow_versions(workflow_id,version,config,published_by,started_at) VALUES('wf',1,$1,'root','2026-01-01T00:00:00Z')`,[config]);
  await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence,outcome,status,source_version,recorded_at)
    SELECT 'review','c'||g,'c'||g,'shop','acct',now()-make_interval(hours=>g%2000),'{"source":"publication","name":"作品"}','{}','pending',1,now() FROM generate_series(1,$1) g`,[N]);
  await db.query(`UPDATE business_archive.work_orders SET assignee='r'||(substr(case_id,2)::int%50),state=CASE WHEN substr(case_id,2)::int%10=0 THEN 'assigned' ELSE 'completed' END`);
  // One plain submission event and one routed evidence event per round.
  await db.query(`INSERT INTO business_archive.received_events(event_id,digest,domain,case_id,attempt_id,source_version,ai_evidence)
    SELECT 'e'||g,'d','review','c'||g,'c'||g,1,jsonb_build_object('routing',jsonb_build_object('level',CASE WHEN g%200=0 THEN 'R4' ELSE 'R1' END,'review','standard','coverage','complete'))
    FROM generate_series(1,$1) g`,[N]);
  await db.query(`INSERT INTO business_archive.received_events(event_id,digest,domain,case_id,attempt_id,source_version) SELECT 's'||g,'d','review','c'||g,'c'||g,1 FROM generate_series(1,$1) g`,[N]);
  await db.query('VACUUM ANALYZE');
  const store=new PgWorkflowStore(db);
  const run=async(f:()=>Promise<unknown>)=>{await f();const t:number[]=[];for(let i=0;i<5;i++){const s=performance.now();await f();t.push(performance.now()-s);}t.sort((a,b)=>a-b);return t[2]!.toFixed(1).padStart(6);};
  const snapshot=async()=>JSON.stringify([await store.workbench('shop','r7','r7'),await store.counts('shop','r7','r7','','','','',''),
    (await store.orders('shop','r7','','','all','r7','',500)).map(r=>r.id),await store.summary('shop','r7','r7')]);
  const report=async(label:string)=>console.log(label.padEnd(12),'workbench',await run(()=>store.workbench('shop','r7','r7')),'counts',await run(()=>store.counts('shop','r7','r7','','','','','')),
    'orders',await run(()=>store.orders('shop','r7','','','team','r7','',50)),'summary',await run(()=>store.summary('shop','r7','r7')),'ms');
  const plan=async(label:string)=>{
    if(!process.env.PLAN) return;
    // Print the visible-CTE part of the workbench plan as issued by the store.
    const original=db.query.bind(db);let captured:{sql:string;args?:unknown[]}|undefined;
    (db as unknown as {query:unknown}).query=(sql:string,args?:unknown[])=>{captured??={sql,args};return original(sql,args);};
    await store.workbench('shop','r7','r7');(db as unknown as {query:unknown}).query=original;
    const {rows}=await db.query<{'QUERY PLAN':string}>('EXPLAIN (ANALYZE,COSTS OFF) '+captured!.sql,captured!.args);
    const lines=rows.map(r=>r["QUERY PLAN"]);
    const s=lines.findIndex(l=>l.includes("CTE visible")),e=lines.findIndex(l=>l.includes("CTE entries"));
    console.log(lines.slice(s,e).filter(l=>!/Buffers|Searches|Heap/.test(l)).join("\n"));
    console.log("== plan "+label);
  };
  await plan("with index");
  const withIndex=await snapshot();await report('with index');
  await db.query('DROP INDEX business_archive.received_events_restricted');await db.query('ANALYZE');
  await plan("no index");
  const without=await snapshot();await report('no index');
  console.log('same results',withIndex===without);
}finally{await db.close();await pg.close();}
