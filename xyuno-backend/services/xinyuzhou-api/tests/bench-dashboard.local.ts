// Local-only benchmark for product dashboard statements on a synthetic temporary database (loopback PG only).
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 ACCOUNTS=10000 MESSAGES=1000000 node --import tsx tests/bench-dashboard.local.ts
import pgDriver from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateComponent} from '../src/data/migrations/runner.js';
import {PgDashboardRepository} from '../src/data/repositories/product-dashboard.js';
const A=Number(process.env.ACCOUNTS??10000), W=Math.round(A*0.3), C=A*6, M=Number(process.env.MESSAGES??1000000), U=Number(process.env.USAGE??300000);
type Call={text:string;values?:unknown[]};
// Record statements at the driver so Drizzle and raw pg calls are both captured.
const capture:{calls:Call[]|null}={calls:null};
const originalQuery=pgDriver.Client.prototype.query as (...a:unknown[])=>unknown;
(pgDriver.Client.prototype as unknown as {query:unknown}).query=function(this:unknown,...a:unknown[]){
  const [q,v]=a as [string|{text:string;values?:unknown[]},unknown[]|undefined];
  capture.calls?.push(typeof q==='string'?{text:q,values:v}:{text:q.text,values:q.values??v});
  return originalQuery.apply(this,a);
};
const pg=await localCaseDatabase(),db=new Database(pg.config,'bench');
try{
  await db.migrate();await db.transaction(c=>migrateComponent(c,'product'));
  const seed=performance.now();
  await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,created_at) SELECT 'a'||g,'t'||(g%5),'u'||g,now()-make_interval(hours=>g%2160) FROM generate_series(1,$1) g`,[A]);
  await db.query(`INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status,source_work_id,published_at)
    SELECT 'p'||g,'a'||(g%$2+1),CASE WHEN g%2=0 THEN 'character' ELSE 'story' END,'作品'||g,'{"tags":["x"],"categories":["c"]}','public','approved','w'||g,now()-make_interval(days=>g%90) FROM generate_series(1,$1) g`,[W,A]);
  await db.query(`INSERT INTO conversations(id,account_id,title,kind,work_snapshot)
    SELECT 'v'||g,'a'||(g%$2+1),'t','character',jsonb_build_object('publication_id','p'||(g%$3+1)) FROM generate_series(1,$1) g`,[C,A,W]);
  await db.query(`UPDATE conversations SET work_id='w'||(substr(id,2)::int%$1+1)`,[W]);
  await db.query(`INSERT INTO messages(id,conversation_id,seq,role,content,created_at)
    SELECT 'm'||g,'v'||(g%$2+1),g/$2,CASE WHEN g%2=0 THEN 'user' ELSE 'assistant' END,'hello',now()-make_interval(mins=>g%129600) FROM generate_series(1,$1) g`,[M,C]);
  await db.query(`INSERT INTO product_usage_events(id,account_id,tenant_id,feature,source,result,duration_ms,created_at,publication_id)
    SELECT 'e'||g,'a'||(g%$2+1),'t'||((g%$2+1)%5),(ARRAY['conversation_turn','work_view','work_like','regenerate'])[g%4+1],'conversation',
      CASE WHEN g%10=0 THEN 'failure' ELSE 'success' END,g%3000,now()-make_interval(mins=>g%129600),'p'||(g%$3+1) FROM generate_series(1,$1) g`,[U,A,W]);
  await db.query(`INSERT INTO account_activity_days(account_id,day,active_ms) SELECT 'a'||a,current_date-d,60000*(1+(a+d)%30)
    FROM generate_series(1,$1) a,generate_series(0,89) d WHERE (a+d)%4=0`,[A]);
  await db.query(`INSERT INTO account_activity(account_id,total_ms,last_active_at) SELECT 'a'||g,g*1000,now()-make_interval(hours=>g%720) FROM generate_series(1,$1) g`,[A]);
  await db.query(`INSERT INTO product_collections(id,account_id,publication_id) SELECT 'k'||g,'a'||(g%$2+1),'p'||(g%$3+1) FROM generate_series(1,$1) g ON CONFLICT DO NOTHING`,[A*3,A,W]);
  // Optional statements (for example candidate indexes) applied before statistics are gathered.
  if(process.env.EXTRA_SQL) await db.query(process.env.EXTRA_SQL);
  await db.query('ANALYZE');
  const sizes=(await db.query(`SELECT relname,n_live_tup FROM pg_stat_user_tables WHERE schemaname='bench' AND n_live_tup>0 ORDER BY 2 DESC LIMIT 8`)).rows;
  console.log('seeded in',((performance.now()-seed)/1000).toFixed(1),'s',JSON.stringify(sizes));
  const repo=new PgDashboardRepository(db),to=new Date(),from=new Date(Date.now()-30*86400e3),range:[null,Date,Date]=[null,from,to];
  const f={scope:null};
  const cases:[string,()=>Promise<unknown>][]=[
    ['kpiDaily',()=>repo.kpiDaily(f,from,to)],
    ['workRows',()=>repo.workRows(f,'approved',from,to)],
    ['cardRows',()=>repo.cardRows(f,from,to)],
    ['userAggregates',()=>repo.userAggregates(range)],
    ['usageAggregates',()=>repo.usageAggregates(range)],
    ['durationAggregates',()=>repo.durationAggregates(range)],
    ['retention',()=>repo.retention(range)],
    ['startedConversations',()=>repo.startedConversations(range)],
    ['activitySeries mau',()=>repo.activitySeries(range,'mau',29)],
    ['cohorts',()=>repo.cohorts(range)],
  ];
  const only=process.env.ONLY;
  for(const [name,fn] of cases){
    if(only && !name.startsWith(only)) continue;
    await fn();
    const s=performance.now();await fn();const ms=performance.now()-s;
    capture.calls=[];await fn();const calls=capture.calls.filter(c=>!/set_config/.test(c.text));capture.calls=null;
    console.log(`\n## ${name}: ${ms.toFixed(0)} ms`);
    for(const call of calls){
      const {rows}=await db.query<{'QUERY PLAN':string}>('EXPLAIN (ANALYZE,COSTS OFF,TIMING OFF) '+call.text,call.values);
      const lines=rows.map(r=>r['QUERY PLAN']);
      for(const l of lines) if(/Seq Scan|loops=[0-9]{3,}|Execution Time|Rows Removed by Filter: [0-9]{5,}/.test(l)) console.log('  '+l.trim().slice(0,170));
    }
  }
}finally{await db.close();await pg.close();}
