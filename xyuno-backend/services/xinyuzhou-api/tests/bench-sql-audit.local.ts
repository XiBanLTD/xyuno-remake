// Local-only SQL audit for business-admin work-order queries on a synthetic temporary database (loopback PG only).
// Captures each store call's SQL and prints timing plus EXPLAIN ANALYZE hot spots.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 ORDERS=20000 node --import tsx tests/bench-sql-audit.local.ts
import type {QueryResultRow} from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {PgWorkflowStore} from '../src/data/cases/workflows.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
const N=Number(process.env.ORDERS??20000), reviewers=Array.from({length:50},(_,i)=>'r'+i);
class Capturing extends Database {
  captured:{sql:string;args?:unknown[]}[]|null=null;
  override async query<T extends QueryResultRow=QueryResultRow>(sql:string,args?:unknown[]){
    this.captured?.push({sql,args});
    return super.query<T>(sql,args);
  }
}
const pg=await localCaseDatabase(),db=new Capturing(pg.config,'public');
type Plan={'Node Type':string;'Actual Total Time':number;'Actual Rows':number;'Actual Loops':number;'Relation Name'?:string;'Index Name'?:string;'Subplan Name'?:string;'Shared Hit Blocks'?:number;Plans?:Plan[]};
const walk=(p:Plan,out:Plan[]=[])=>{out.push(p);for(const c of p.Plans??[])walk(c,out);return out;};
try{
  await migrateCaseSchema(db);
  const config=JSON.stringify({name:'flow',reviewers,actions:['publish'],reasons:[],sla_hours:48});
  await db.query(`INSERT INTO business_archive.workflows(id,tenant_id,domain,source,enabled,version,draft,published) VALUES('wf','shop','review','publication',true,1,$1,$1)`,[config]);
  await db.query(`INSERT INTO business_archive.workflow_versions(workflow_id,version,config,published_by,started_at) VALUES('wf',1,$1,'root','2026-01-01T00:00:00Z')`,[config]);
  await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence,outcome,status,source_version,recorded_at)
    SELECT 'review','c'||g,'c'||g,'shop','acct',now()-make_interval(hours=>g%2000),'{"source":"publication","name":"作品"}','{}','pending',1,now() FROM generate_series(1,$1) g`,[N]);
  await db.query(`UPDATE business_archive.work_orders o SET assignee=a.r,state=CASE WHEN a.n%3=0 THEN 'assigned' ELSE 'completed' END,
    history=jsonb_build_array(jsonb_build_object('event','received','at',now()-make_interval(hours=>(a.n%1900)::int)),
      jsonb_build_object('event','claim','actor',a.r,'at',now()-make_interval(hours=>(a.n%1900)::int)),
      jsonb_build_object('event','assign','actor','root','assignee',a.r,'previous',a.p,'at',now()-make_interval(hours=>(a.n%1800)::int)),
      jsonb_build_object('event','check','actor',a.r,'at',now()-make_interval(hours=>(a.n%1700)::int)),
      jsonb_build_object('event','decide','actor',a.r,'conclusion','approved','at',now()-make_interval(hours=>(a.n%1600)::int)))
    FROM (SELECT id,row_number() OVER (ORDER BY id) n,'r'||(row_number() OVER (ORDER BY id))%50 r,'r'||((row_number() OVER (ORDER BY id))+7)%50 p FROM business_archive.work_orders) a WHERE a.id=o.id`);
  // Optional statements (for example candidate indexes) applied before statistics are gathered.
  if(process.env.EXTRA_SQL) await db.query(process.env.EXTRA_SQL);
  await db.query('ANALYZE');
  const store=new PgWorkflowStore(db);
  const today=new Date().toISOString().slice(0,10), from=new Date(Date.now()-29*86400e3).toISOString().slice(0,10);
  const cases:[string,()=>Promise<unknown>][]=[
    ['workload 7d',()=>store.workload(null,{from:new Date(Date.now()-6*86400e3).toISOString().slice(0,10),to:today},'')],
    ['workload 30d',()=>store.workload(null,{from,to:today},'')],
    ['workloadDetail 30d',()=>store.workloadDetail(null,{from,to:today},'','r7')],
    ['counts',()=>store.counts(null,null,'r7','','','','','')],
    ['counts reviewer',()=>store.counts('shop','r7','r7','','','','','')],
    ['summary',()=>store.summary(null,null,'r7')],
    ['orders team',()=>store.orders(null,null,'','','team','r7','',50)],
    ['orders all by created_at',()=>store.orders(null,null,'','','all','r7','',50,{field:'created_at',direction:'desc'})],
    ['orders handled',()=>store.orders(null,null,'','','handled','r7','',50)],
    ['orders completed',()=>store.orders(null,null,'','','completed','r7','',50)],
    ['workbench',()=>store.workbench(null,null,'r7')],
    ['workbenchTrend 30d',()=>store.workbenchTrend(null,null,'r7',{from,to:today})],
    ['notices',()=>store.notices(null,null,'r7',null,21,{unread:false,event:'',q:''})],
  ];
  const only=process.env.ONLY;
  for(const [name,fn] of cases){
    if(only && !name.startsWith(only)) continue;
    if(process.env.PLAN_TEXT){
      db.captured=[];await fn();const calls=db.captured;db.captured=null;
      for(const call of calls){
        const {rows}=await db.query<{'QUERY PLAN':string}>('EXPLAIN (ANALYZE,COSTS OFF) '+call.sql,call.args);
        console.log(`\n## ${name}\n`+rows.map(r=>r['QUERY PLAN']).join('\n'));
      }
      continue;
    }
    await fn();
    const t:number[]=[];
    for(let i=0;i<3;i++){const s=performance.now();await fn();t.push(performance.now()-s);}
    t.sort((a,b)=>a-b);
    db.captured=[];await fn();const calls=db.captured;db.captured=null;
    console.log(`\n## ${name}: median ${t[1]!.toFixed(1)} ms, ${calls.length} statement(s)`);
    for(const call of calls){
      const {rows:[row]}=await db.query<{'QUERY PLAN':[{Plan:Plan;'Execution Time':number}]}>('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+call.sql,call.args);
      const [{Plan:plan,'Execution Time':exec}]=row!['QUERY PLAN'];
      const nodes=walk(plan);
      const scans=nodes.filter(n=>/Scan/.test(n['Node Type'])&&n['Relation Name']);
      console.log(`  exec ${exec.toFixed(1)} ms, shared hit ${plan['Shared Hit Blocks']??0} blocks`);
      // Biggest per-node work: loops x rows identifies repeated subplans and full expansions.
      for(const n of [...nodes].sort((a,b)=>b['Actual Rows']*b['Actual Loops']-a['Actual Rows']*a['Actual Loops']).slice(0,5))
        console.log(`  - ${n['Node Type']}${n['Relation Name']?' '+n['Relation Name']:''}${n['Index Name']?' via '+n['Index Name']:''}${n['Subplan Name']?' ['+n['Subplan Name']+']':''} rows=${n['Actual Rows']} loops=${n['Actual Loops']} total=${(n['Actual Total Time']*n['Actual Loops']).toFixed(1)}ms`);
      const seq=[...new Set(scans.filter(n=>n['Node Type']==='Seq Scan').map(n=>n['Relation Name']))];
      if(seq.length) console.log(`  seq scans: ${seq.join(', ')}`);
    }
  }
}finally{await db.close();await pg.close();}
