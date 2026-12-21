// Local-only mixed business-admin load on synthetic data (loopback PG only).
// Virtual operators repeat a weighted mix of admin reads with think time against one pool,
// reporting per-action latency, throughput and pool acquisition wait. POOL overrides the pool
// size for this experiment only; the production Database keeps its fixed size.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 OPERATORS=10,30,60 POOL=4 node --import tsx tests/bench-admin-mix.local.ts
import pg from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {PgWorkflowStore} from '../src/data/cases/workflows.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PgModerationOperations} from '../src/data/security-audit/operations.js';
import {PgAuditStore} from '../src/data/security-audit/repository.js';
import {alertKinds} from '../src/business/ports/moderation-operations.js';
import {FrozenModeration} from '../src/business/cases/frozen-moderation.js';
import {PgFrozenModeration} from '../src/data/cases/frozen-moderation.js';
// FROZEN_JOBS>0 adds a frozen-work scan backlog drained on the same pool, ticking like the runtime timer.
const FROZEN_JOBS=Number(process.env.FROZEN_JOBS??0),DETECT_MS=Number(process.env.DETECT_MS??15);
const ORDERS=Number(process.env.ORDERS??20000),AUDITS=Number(process.env.AUDITS??100000),ALERTS=Number(process.env.ALERTS??20000);
const OPERATORS=(process.env.OPERATORS??'10,30,60').split(',').map(Number),POOLS=(process.env.POOL??'4').split(',').map(Number);
const SECONDS=Number(process.env.SECONDS??20),THINK=Number(process.env.THINK_MS??1000);
const reviewers=Array.from({length:50},(_,i)=>'r'+i);
const pgc=await localCaseDatabase(),seed=new Database(pgc.config,'public');
const percentile=(v:number[],p:number)=>{if(!v.length)return 0;const s=[...v].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(p*s.length))]!;};
try{
  await migrateCaseSchema(seed);
  const config=JSON.stringify({name:'flow',reviewers,actions:['publish'],reasons:[],sla_hours:48});
  await seed.query(`INSERT INTO business_archive.workflows(id,tenant_id,domain,source,enabled,version,draft,published) VALUES('wf','shop','review','publication',true,1,$1,$1)`,[config]);
  await seed.query(`INSERT INTO business_archive.workflow_versions(workflow_id,version,config,published_by,started_at) VALUES('wf',1,$1,'root','2026-01-01T00:00:00Z')`,[config]);
  await seed.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence,outcome,status,source_version,recorded_at)
    SELECT 'review','c'||g,'c'||g,'shop','acct',now()-make_interval(hours=>g%2000),'{"source":"publication","name":"作品"}','{}','pending',1,now() FROM generate_series(1,$1) g`,[ORDERS]);
  await seed.query(`UPDATE business_archive.work_orders o SET assignee=a.r,state=CASE WHEN a.n%3=0 THEN 'assigned' ELSE 'completed' END,
    history=jsonb_build_array(jsonb_build_object('event','received','at',now()-make_interval(hours=>(a.n%1900)::int)),
      jsonb_build_object('event','claim','actor',a.r,'assignee',a.r,'at',now()-make_interval(hours=>(a.n%1900)::int)),
      jsonb_build_object('event','assign','actor','root','assignee',a.r,'previous',a.p,'at',now()-make_interval(hours=>(a.n%1800)::int)),
      jsonb_build_object('event','check','actor',a.r,'at',now()-make_interval(hours=>(a.n%1700)::int)),
      jsonb_build_object('event','decide','actor',a.r,'conclusion','approved','at',now()-make_interval(hours=>(a.n%1600)::int)))
    FROM (SELECT id,row_number() OVER (ORDER BY id) n,'r'||(row_number() OVER (ORDER BY id))%50 r,'r'||((row_number() OVER (ORDER BY id))+7)%50 p FROM business_archive.work_orders) a WHERE a.id=o.id`);
  await seed.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
    SELECT 'r'||g,'d'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,now()-make_interval(secs=>(g*13)%2592000),
      CASE WHEN g%3=0 THEN 'R'||(1+g%4) ELSE (ARRAY['high','medium','low','none'])[g%4+1] END,NULL,'pass',repeat('内容',40),'{"Labels":[]}',
      jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' ELSE 'cloud_sync' END,'direction','input','status','detected',
        'model_id','m'||(g%3),'extra',repeat('x',400)),'a'||(g%500),'shop'
    FROM generate_series(1,$1) g`,[AUDITS]);
  await seed.query(`INSERT INTO business_archive.moderation_alerts(tenant_id,kind,object_key,level,status,count,first_at,last_at)
    SELECT 'shop',(ARRAY['r4_exposure','guardrail_bypass','guardrail_unavailable'])[g%3+1],'k'||g,CASE WHEN g%4=0 THEN 'R3' ELSE 'R4' END,
      CASE WHEN g%20=0 THEN 'open' WHEN g%20=1 THEN 'claimed' ELSE 'closed' END,1,now()-make_interval(mins=>g),now()-make_interval(mins=>g)
    FROM generate_series(1,$1) g`,[ALERTS]);
  await seed.query('ANALYZE');
  await seed.close();
  // A tenant without workflows, so backlog cases add no work orders to the admin data above.
  const seedFrozen=async(db:Database)=>{
    await db.query(`DELETE FROM business_archive.frozen_moderation_jobs`);
    if(!FROZEN_JOBS) return;
    await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence,outcome,status,source_version,recorded_at)
      SELECT 'review','f'||g,'f'||g,'frozen','acct',now(),jsonb_build_object('source','publication','snapshot',
        jsonb_build_object('name','作品'||g,'content',jsonb_build_object('introduction','简介'||g,'opening','开场'||g))),'{}','pending',1,now()
      FROM generate_series(1,$1) g ON CONFLICT DO NOTHING`,[FROZEN_JOBS]);
    await db.query(`INSERT INTO business_archive.frozen_moderation_jobs(id,case_id,attempt_id,tenant_id,source_version,policy)
      SELECT 'j'||g,'f'||g,'f'||g,'frozen',1,'{"version":"1","mode":"enforce","timeout_ms":5000,"requests_per_minute":60000}'
      FROM generate_series(1,$1) g`,[FROZEN_JOBS]);
  };
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),week=new Date(Date.now()-6*86400e3).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const period={start_at:new Date(Date.now()-7*86400e3).toISOString(),end_at:new Date(Date.now()+60e3).toISOString()};
  const subscription={kinds:[...alertKinds],levels:['R4'] as ('R3'|'R4')[],seen_at:null};
  for(const poolSize of POOLS) for(const operators of OPERATORS){
    const db=new Database(pgc.config,'public');
    // Experiment-only pool override; Database itself always constructs a 4-connection pool.
    await db.pool.end();
    (db as unknown as {pool:pg.Pool}).pool=new pg.Pool({...pgc.config,max:poolSize,connectionTimeoutMillis:5000});
    const waits:number[]=[];db.observeAcquisition=ms=>waits.push(ms);
    const store=new PgWorkflowStore(db),alerts=new PgModerationOperations(db),audit=new PgAuditStore(db);
    // Weighted mix of what an operator's console issues; the list refresh sends counts and a page together.
    const actions:[string,number,(actor:string)=>Promise<unknown>][]=[
      ['list(counts+orders)',40,a=>Promise.all([store.counts('shop',a,a,'','','','',''),store.orders('shop',a,'','','team',a,'',50)])],
      ['workbench',15,a=>store.workbench('shop',a,a)],
      ['notices',10,a=>store.notices('shop',a,a,null,21,{unread:false,event:'',q:''})],
      ['alert-notices',25,()=>alerts.alertNotices('shop',subscription,20)],
      ['audit-records 7d',5,()=>audit.dashboardRecords({superadmin:false,tenant_id:'shop'},period,{dimension:'all',scenario:'all',metric:'total',page:1,page_size:20})],
      ['workload 7d',5,()=>store.workload('shop',{from:week,to:today},'')],
    ];
    const total=actions.reduce((n,[, w])=>n+w,0),lat=new Map<string,number[]>(actions.map(([n])=>[n,[]]));
    let errors=0,done=0;
    await seedFrozen(db);
    // Real worker and store; only the detector (fixed delay) and result delivery (one short transaction) are simulated.
    const worker=new FrozenModeration(new PgFrozenModeration(db),async()=>({version:'1',mode:'enforce',timeout_ms:5000,requests_per_minute:60000}),
      {check:async input=>{await new Promise(r=>setTimeout(r,DETECT_MS));return {suggestion:'pass',request_id:input.dataId,risk_level:'none',labels:[]};}},
      async()=>({}),async()=>{await db.transaction(c=>c.query('SELECT 1'));});
    let draining:Promise<void>|undefined,stopped=false;
    const frozenTimer=FROZEN_JOBS?setInterval(()=>{
      if(draining||stopped) return;
      draining=worker.drain(()=>!stopped).catch(()=>{errors++;}).finally(()=>{draining=undefined;});
    },1000):undefined;
    const end=performance.now()+SECONDS*1000;
    await Promise.all(Array.from({length:operators},async(_,i)=>{
      const actor='r'+(i%50);
      await new Promise(r=>setTimeout(r,Math.random()*THINK));
      while(performance.now()<end){
        let pick=Math.random()*total,action=actions[0]!;
        for(const a of actions){if((pick-=a[1])<0){action=a;break;}}
        const s=performance.now();
        try{await action[2](actor);lat.get(action[0])!.push(performance.now()-s);done++;}catch{errors++;}
        await new Promise(r=>setTimeout(r,THINK*(0.5+Math.random())));
      }
    }));
    stopped=true;clearInterval(frozenTimer);await draining;
    const frozenDone=FROZEN_JOBS?(await db.query<{n:number}>(`SELECT count(*)::int n FROM business_archive.frozen_moderation_jobs WHERE state IN ('completed','cancelled')`)).rows[0]!.n:0;
    await db.close();
    if(FROZEN_JOBS) console.log(`\nfrozen backlog ${FROZEN_JOBS}: ${frozenDone} finished in ${SECONDS}s (${(frozenDone/SECONDS).toFixed(1)}/s)`);
    console.log(`## pool ${poolSize}, operators ${operators}, ${SECONDS}s, think ~${THINK}ms: ${(done/SECONDS).toFixed(1)} actions/s, errors ${errors}, pool wait p50 ${percentile(waits,.5).toFixed(1)} p95 ${percentile(waits,.95).toFixed(1)} max ${Math.max(0,...waits).toFixed(0)} ms`);
    for(const [name,v] of lat) console.log(`  ${name.padEnd(20)} n=${String(v.length).padStart(5)} p50 ${percentile(v,.5).toFixed(0).padStart(6)} p95 ${percentile(v,.95).toFixed(0).padStart(6)} max ${Math.max(0,...v).toFixed(0).padStart(6)} ms`);
  }
}finally{await pgc.close();}
