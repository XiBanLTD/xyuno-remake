// Local-only equivalence check for crew workload SQL on varied synthetic histories (loopback PG only).
// Writes every workload/workloadDetail result to OUT so two code versions can be diffed.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 ORDERS=3000 OUT=/tmp/workload-before.json node --import tsx tests/workload-equivalence.local.ts
import {writeFileSync} from 'node:fs';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {PgWorkflowStore} from '../src/data/cases/workflows.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
// Fixed instant so two runs seed identical histories relative to the queried day windows.
const anchor=process.env.ANCHOR??"2026-12-21T04:00:00Z";
const N=Number(process.env.ORDERS??3000), reviewers=Array.from({length:12},(_,i)=>'r'+i);
const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
try{
  await migrateCaseSchema(db);
  // One workflow carries a processing window so due/overdue queues have members.
  const flow=(sla?:number)=>JSON.stringify({name:'flow',reviewers,actions:['publish'],reasons:[],...(sla?{sla_hours:sla}:{})});
  for(const [id,tenant,source,sla] of [['wf','shop','publication',400],['wf2','other','publication',undefined],['wf3','shop','generation',undefined]] as const){
    const config=flow(sla);
    await db.query(`INSERT INTO business_archive.workflows(id,tenant_id,domain,source,enabled,version,draft,published) VALUES($1,$2,'review',$3,true,1,$4,$4)`,[id,tenant,source,config]);
    await db.query(`INSERT INTO business_archive.workflow_versions(workflow_id,version,config,published_by,started_at) VALUES($1,1,$2,'root','2026-01-01T00:00:00Z')`,[id,config]);
  }
  // Every 9th case is a generation submission; every 27th of those has no usable evidence (insufficient).
  await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence,outcome,status,source_version,recorded_at)
    SELECT 'review','c'||g,'c'||g,CASE WHEN g%5=0 THEN 'other' ELSE 'shop' END,'acct',$2::timestamptz-make_interval(hours=>g%900),
      CASE WHEN g%27=0 THEN '{"source":"generation"}'::jsonb WHEN g%9=0 THEN '{"source":"generation","input_text":"x"}'::jsonb
        ELSE '{"source":"publication","name":"作品"}'::jsonb END,'{}','pending',1,now() FROM generate_series(1,$1) g`,[N,anchor]);
  // Every 11th case gets a newer round so its first order is no longer the current round.
  await db.query(`INSERT INTO business_archive.case_files(domain,case_id,attempt_id,tenant_id,account_id,submitted_at,evidence,outcome,status,source_version,recorded_at)
    SELECT domain,case_id,case_id||'-2',tenant_id,account_id,submitted_at+interval '1 hour',evidence,outcome,status,2,now()
    FROM business_archive.case_files WHERE substr(case_id,2)::int%11=0`);
  // Deterministic ids so both runs give each case the same history and comparable output.
  await db.query(`UPDATE business_archive.work_orders o SET id='o-'||o.case_id||'-'||o.attempt_id,created_at=f.submitted_at
    FROM business_archive.case_files f WHERE (f.domain,f.case_id,f.attempt_id)=(o.domain,o.case_id,o.attempt_id)`);
  // Varied histories: handovers with and without previous owners, repeated hand-backs, decisions by
  // someone other than the holder, check issues, and events spread across window edges.
  await db.query(`WITH o AS (SELECT id,row_number() OVER (ORDER BY id)::int n FROM business_archive.work_orders),
    ev AS (
      SELECT o.id,o.n,k,CASE WHEN k=0 THEN 'received'
          ELSE (ARRAY['claim','assign','check','check_issue','check_resolved','decide','assign','claim'])[(o.n+k*3)%8+1] END AS kind
      FROM o CROSS JOIN LATERAL generate_series(0,1+o.n%7) k
    ), h AS (
      SELECT id,n,jsonb_agg(jsonb_strip_nulls(jsonb_build_object('event',kind,
          'at',$1::timestamptz-make_interval(hours=>n%800)+make_interval(mins=>k*(7+n%300)),
          'actor',CASE WHEN kind<>'received' THEN 'r'||((n+k)%12) END,
          'assignee',CASE WHEN kind='received' AND n%4<>0 THEN 'r'||(n%12)
            WHEN kind IN ('claim','assign') THEN 'r'||((n*k+1)%12) END,
          'previous',CASE WHEN kind IN ('claim','assign') AND (n+k)%5<>0 THEN 'r'||((n+k-1)%12) END,
          'conclusion',CASE WHEN kind='decide' THEN (ARRAY['approved','rejected','upheld','dismissed'])[(n+k)%4+1] END))
        ORDER BY k) AS history
      FROM ev GROUP BY id,n
    )
    UPDATE business_archive.work_orders w SET history=h.history||CASE WHEN w.source<>'generation' AND h.n%4 IN (1,3)
        THEN jsonb_build_array(jsonb_build_object('event','decide','actor','r'||(h.n%12),'conclusion','approved',
          'at',$1::timestamptz-make_interval(hours=>h.n%800)+interval '9 hours')) ELSE '[]'::jsonb END,
      state=(ARRAY['assigned','assigned','completed','available','failed','unknown','assigned','completed','superseded'])[h.n%9+1],
      assignee=CASE WHEN h.n%13=0 THEN NULL ELSE 'r'||(h.n%12) END,
      -- Some orders still in a queue carry an earlier approval, so previews show approval times.
      -- Generation orders are left out: a conclusion there feeds the result outbox trigger.
      conclusion=CASE WHEN w.source<>'generation' THEN (ARRAY[NULL,'approved','rejected','approved'])[h.n%4+1] END
    FROM h WHERE w.id=h.id`,[anchor]);
  await db.query('ANALYZE');
  const store=new PgWorkflowStore(db);
  const day=(offset:number)=>new Date(Date.parse(anchor)+offset*86400e3).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const windows=[{from:day(-6),to:day(0)},{from:day(-29),to:day(0)},{from:day(-20),to:day(-14)},{from:day(0),to:day(0)}];
  const out:Record<string,unknown>={};
  let elapsed=0;
  for(const tenant of [null,'shop','other']) for(const source of ['','publication','generation']) for(const w of windows){
    const key=`${tenant}|${source}|${w.from}..${w.to}`;
    const s=performance.now();
    out['workload '+key]=await store.workload(tenant,w,source);
    elapsed+=performance.now()-s;
    for(const admin of ['r3','r7','nobody']) out[`detail ${key}|${admin}`]=await store.workloadDetail(tenant,w,source,admin);
  }
  // Work-order list badges, summary, workbench and notices for managers and scoped reviewers.
  for(const [tenant,viewer,actor] of [[null,null,'r3'],['shop',null,'r7'],['shop','r7','r7'],['other','r2','r2'],[null,null,'nobody']] as const){
    const key=`${tenant}|${viewer}|${actor}`;
    for(const [domain,source,states,conclusions,activity] of [['','','','',''],['review','publication','',''
      ,''],['','','assigned,available','',''],['','','','approved,undecided',''],['','','','',day(-3)]])
      out[`counts ${key}|${domain}|${source}|${states}|${conclusions}|${activity}`]=await store.counts(tenant,viewer,actor,domain,source,states,conclusions,activity);
    out['summary '+key]=await store.summary(tenant,viewer,actor);
    out['workbench '+key]=await store.workbench(tenant,viewer,actor);
    out['trend '+key]=await store.workbenchTrend(tenant,viewer,actor,windows[1]!);
    out['notices '+key]=await store.notices(tenant,viewer,actor,null,50,{unread:false,event:'',q:''});
  }
  writeFileSync(process.env.OUT??'/tmp/workload.json',JSON.stringify(out,null,1));
  const people=(out[`workload null||${windows[1]!.from}..${windows[1]!.to}`] as {people:unknown[]}).people.length;
  console.log(`${Object.keys(out).length} results, workload total ${elapsed.toFixed(0)} ms, 30d people ${people}`);
}finally{await db.close();await pg.close();}
