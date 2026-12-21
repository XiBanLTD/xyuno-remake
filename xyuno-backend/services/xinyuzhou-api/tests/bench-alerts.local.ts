// Local-only benchmark and equivalence dump for moderation alert reads (loopback PG only).
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 ALERTS=50000 OUT=/tmp/alerts.json node --import tsx tests/bench-alerts.local.ts
import {writeFileSync} from 'node:fs';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
import {PgModerationOperations} from '../src/data/security-audit/operations.js';
import {alertKinds} from '../src/business/ports/moderation-operations.js';
const N=Number(process.env.ALERTS??50000);
const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
try{
  await migrateCaseSchema(db);
  // Most alerts are closed history; open ones are spread over tenants. Several share one second with
  // fractional parts of different lengths, where text and time order disagree.
  await db.query(`INSERT INTO business_archive.moderation_alerts(tenant_id,kind,object_key,level,status,count,first_at,last_at)
    SELECT 't'||(g%8),(ARRAY['r4_exposure','guardrail_bypass','guardrail_unavailable'])[g%3+1],'k'||g,CASE WHEN g%4=0 THEN 'R3' ELSE 'R4' END,
      CASE WHEN g%20=0 THEN 'open' WHEN g%20=1 THEN 'claimed' ELSE 'closed' END,1,
      '2026-12-01T00:00:00Z'::timestamptz+make_interval(secs=>(g/4)::int),
      '2026-12-01T00:00:00Z'::timestamptz+make_interval(secs=>(g/4)::int)
        +(CASE g%4 WHEN 0 THEN 0 WHEN 1 THEN 0.5 WHEN 2 THEN 0.52 ELSE 0.123 END)*interval '1 second'
    FROM generate_series(1,$1) g`,[N]);
  await db.query(`UPDATE business_archive.moderation_alerts SET id=('00000000-0000-0000-0000-'||lpad(substr(object_key,2),12,'0'))::uuid`);
  if(process.env.EXTRA_SQL) await db.query(process.env.EXTRA_SQL);
  await db.query('ANALYZE');
  const store=new PgModerationOperations(db),out:Record<string,unknown>={};
  const subscriptions=[{kinds:[...alertKinds],levels:['R4'] as ('R3'|'R4')[],seen_at:null},
    {kinds:['r4_exposure'] as typeof alertKinds[number][],levels:['R3','R4'] as ('R3'|'R4')[],seen_at:'2026-12-05T00:00:00.5+00:00'}];
  const time=async(name:string,fn:()=>Promise<unknown>)=>{
    await fn();const t:number[]=[];
    for(let i=0;i<5;i++){const s=performance.now();out[name]=await fn();t.push(performance.now()-s);}
    t.sort((a,b)=>a-b);console.log(name.padEnd(28),t[2]!.toFixed(2),'ms');
  };
  for(const tenant of [null,'t3']) for(const [i,s] of subscriptions.entries())
    await time(`notices ${tenant} sub${i}`,()=>store.alertNotices(tenant,s,20));
  for(const tenant of [null,'t3']) for(const status of [null,'open','closed'] as const) for(const offset of [0,40])
    await time(`alerts ${tenant} ${status} @${offset}`,()=>store.alerts(tenant,status,20,offset));
  if(process.env.OUT) writeFileSync(process.env.OUT,JSON.stringify(out,null,1));
}finally{await db.close();await pg.close();}
