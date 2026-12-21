// Local-only benchmark for business-admin workbench queries on a synthetic temporary database (loopback PG only).
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 ORDERS=20000 node --import tsx tests/bench-workbench.local.ts
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {PgWorkflowStore} from '../src/data/cases/workflows.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
const N=Number(process.env.ORDERS??20000), reviewers=Array.from({length:50},(_,i)=>'r'+i);
const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
try{
  await migrateCaseSchema(db);
  const config=JSON.stringify({name:'flow',reviewers,actions:['publish'],reasons:[]});
  await db.query(`INSERT INTO business_archive.workflows(id,tenant_id,domain,source,enabled,version,draft,published) VALUES('wf','shop','review','publication',true,1,$1,$1)`,[config]);
  await db.query(`INSERT INTO business_archive.workflow_versions(workflow_id,version,config,published_by,started_at) VALUES('wf',1,$1,'root','2026-01-01T00:00:00Z')`,[config]);
  await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence,outcome,status,source_version,recorded_at)
    SELECT 'review','c'||g,'c'||g,'shop','acct',now()-make_interval(hours=>g%2000),'{"source":"publication","name":"作品"}','{}','pending',1,now() FROM generate_series(1,$1) g`,[N]);
  // Each order: received, claim and decide by one of 50 reviewers, spread over the past 80 days.
  await db.query(`UPDATE business_archive.work_orders o SET assignee=a.r,state=CASE WHEN a.n%3=0 THEN 'assigned' ELSE 'completed' END,
    history=jsonb_build_array(jsonb_build_object('event','received','at',now()-make_interval(hours=>(a.n%1900)::int)),
      jsonb_build_object('event','claim','actor',a.r,'at',now()-make_interval(hours=>(a.n%1900)::int)),
      jsonb_build_object('event','assign','actor','root','assignee',a.r,'previous',a.p,'at',now()-make_interval(hours=>(a.n%1800)::int)),
      jsonb_build_object('event','check','actor',a.r,'at',now()-make_interval(hours=>(a.n%1700)::int)),
      jsonb_build_object('event','decide','actor',a.r,'conclusion','approved','at',now()-make_interval(hours=>(a.n%1600)::int)))
    FROM (SELECT id,row_number() OVER (ORDER BY id) n,'r'||(row_number() OVER (ORDER BY id))%50 r,'r'||((row_number() OVER (ORDER BY id))+7)%50 p FROM business_archive.work_orders) a WHERE a.id=o.id`);
  await db.query('ANALYZE');
  const store=new PgWorkflowStore(db);
  const time=async(name:string,fn:()=>Promise<unknown>)=>{await fn();const t=[];for(let i=0;i<5;i++){const s=performance.now();await fn();t.push(performance.now()-s);}t.sort((a,b)=>a-b);console.log(name.padEnd(24),'median',t[2].toFixed(1),'ms');};
  const out:Record<string,unknown>={};
  await time('workbench(manager)',async()=>{out.wb=await store.workbench(null,null,'r7');});
  await time('workbench(reviewer)',async()=>{out.wbr=await store.workbench('shop','r7','r7');});
  await time('notices page',async()=>{out.n=await store.notices(null,null,'r7',null,21,{unread:false,event:'',q:''});});
  await time('counts',async()=>{out.c=await store.counts(null,null,'r7','','','','','');});
  // 20 operators opening the console at once against the default 4-connection pool.
  const burst=await Promise.all(Array.from({length:20},async(_,i)=>{const s=performance.now();await store.workbench(null,null,'r'+i);return performance.now()-s;}));
  burst.sort((a,b)=>a-b);console.log('workbench x20 parallel'.padEnd(24),'p50',burst[9].toFixed(1),'p95',burst[18].toFixed(1),'max',burst[19].toFixed(1),'ms');
  const w=out.wb as Record<string,unknown>;
  console.log('checksum',JSON.stringify({mine:w.mine_count,available:w.available_count,unread:w.unread_count,msgs:(w.messages as unknown[]).length,trend:w.trend,y:w.yesterday,n:(out.n as unknown[]).length,c:out.c}));
}finally{await db.close();await pg.close();}
