// Local-only benchmark for the audit dashboard record list on synthetic records (loopback PG only).
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 RECORDS=200000 node --import tsx tests/bench-audit-records.local.ts
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PgAuditStore} from '../src/data/security-audit/repository.js';
import type {AuditDashboardRecordFilter} from '../src/business/ports/security-audit.js';
const N=Number(process.env.RECORDS??200000);
const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
try{
  await migrateCaseSchema(db);
  // Mix of realtime guardrail (input/output), cloud and card detections over 30 days, with typical raw size.
  await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
    SELECT 'r'||g,'d'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,now()-make_interval(secs=>(g*13)%2592000),
      CASE WHEN g%3=0 THEN 'R'||(1+g%4) WHEN g%3=1 THEN (ARRAY['high','medium','low','none'])[g%4+1] END,
      CASE WHEN g%5=0 THEN 'porn,abuse' END,'pass',repeat('内容',40),'{"Labels":[]}',
      jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' WHEN g%7=0 THEN 'frozen_work_moderation' ELSE 'cloud_sync' END,
        'direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','model_id','m'||(g%3),'model_version','v1',
        'policy_ref','p'||(g%2),'policy_version','1','request_id','q'||g,'extra',repeat('x',400)),
      'a'||(g%500),'t'||(g%4)
    FROM generate_series(1,$1) g`,[N]);
  await db.query('ANALYZE');
  const store=new PgAuditStore(db),now=Date.now();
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
  for(const scenario of ['all','card'] as const){
    await store.dashboard({superadmin:true},period,'all',scenario);
    const s=performance.now();const d=await store.dashboard({superadmin:true},period,'all',scenario) as {total:number};
    console.log(('dashboard '+scenario).padEnd(18),(performance.now()-s).toFixed(0).padStart(6),'ms total',d.total);
  }
  for(const [name,filter] of cases){
    await store.dashboardRecords({superadmin:true},period,filter);
    const s=performance.now();const r=await store.dashboardRecords({superadmin:true},period,filter);
    console.log(name.padEnd(18),(performance.now()-s).toFixed(0).padStart(6),'ms total',r.total,'items',r.items.length);
  }
}finally{await db.close();await pg.close();}
