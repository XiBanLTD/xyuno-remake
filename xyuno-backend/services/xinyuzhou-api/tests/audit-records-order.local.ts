// Local-only check: does the audit dashboard batch loop read every visible record exactly once?
// Records share seconds and have fractional parts of different lengths, where text and time order can disagree.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 OUT=/tmp/audit-order.json node --import tsx tests/audit-records-order.local.ts
import {writeFileSync} from 'node:fs';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PgAuditStore} from '../src/data/security-audit/repository.js';
const N=Number(process.env.RECORDS??6000);
const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
try{
  await migrateCaseSchema(db);
  const collation=(await db.query<{c:string}>(`SELECT datcollate c FROM pg_database WHERE datname=current_database()`)).rows[0]!.c;
  // About 20 records per second; fractions are none, 1, 2, 3 or 6 digits.
  await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,raw,tenant_id)
    SELECT 'r'||lpad(g::text,6,'0'),'d'||g,'chat_detection',
      '2026-12-10T00:00:00Z'::timestamptz+make_interval(secs=>(g/20)::int)
        +(CASE g%5 WHEN 0 THEN 0 WHEN 1 THEN (g%9+1)*0.1 WHEN 2 THEN (g%97+1)*0.01 WHEN 3 THEN (g%997+1)*0.001 ELSE (g%999983+1)*0.000001 END)*interval '1 second',
      'R2',jsonb_build_object('source','realtime_guardrail','direction','input','status','detected'),'t1'
    FROM generate_series(1,$1) g`,[N]);
  await db.query('ANALYZE');
  const store=new PgAuditStore(db);
  const period={start_at:'2026-12-01T00:00:00Z',end_at:'2026-12-20T00:00:00Z'};
  const visible=(await db.query<{n:number}>(`SELECT count(*)::int n FROM business_archive.security_audit_records`)).rows[0]!.n;
  const pages:unknown[]=[];let total=0;
  for(let page=1;page<=Math.ceil(N/500)+1;page++){
    const r=await store.dashboardRecords({superadmin:true},period,{dimension:'all',scenario:'all',metric:'total',page,page_size:500});
    total=r.total;pages.push(r.items.map(i=>i.id+'@'+i.request_time));
  }
  const ids=(pages.flat() as string[]).map(s=>s.split('@')[0]);
  const summary=(await store.dashboard({superadmin:true},period,'all','all') as {total:number}).total;
  console.log(`collation ${collation}; records ${visible}; list total ${total}; listed ${ids.length}, distinct ${new Set(ids).size}; summary total ${summary}`);
  if(process.env.OUT) writeFileSync(process.env.OUT,JSON.stringify({total,summary,pages},null,1));
}finally{await db.close();await pg.close();}
