// Local-only equivalence check for dashboard ranking SQL on varied synthetic data (loopback PG only).
// Writes kpiDaily/workRows/cardRows results to OUT so two code versions can be diffed.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 OUT=/tmp/dashboard-before.json node --import tsx tests/dashboard-equivalence.local.ts
import {writeFileSync} from 'node:fs';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateComponent} from '../src/data/migrations/runner.js';
import {PgDashboardRepository} from '../src/data/repositories/product-dashboard.js';
// Fixed instant so two runs seed identical rows relative to the queried windows.
const anchor=process.env.ANCHOR??'2026-12-21T04:00:00Z';
const A=600,W=300,C=3000,M=40000,U=20000;
const pg=await localCaseDatabase(),db=new Database(pg.config,'equiv');
try{
  await db.migrate();await db.transaction(c=>migrateComponent(c,'product'));
  await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,created_at)
    SELECT 'a'||g,CASE WHEN g%17=0 THEN 'local-board-demo' ELSE 't'||(g%4) END,'u'||g,$2::timestamptz-make_interval(hours=>g%1000)
    FROM generate_series(1,$1) g`,[A,anchor]);
  // Sources: some works have no source, some share a source with the previous work (siblings).
  await db.query(`INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status,source_work_id,published_at,author_name)
    SELECT 'p'||g,'a'||(g%$2+1),CASE WHEN g%2=0 THEN 'character' ELSE 'story' END,'作品'||g,
      jsonb_build_object('tags',jsonb_build_array('t'||(g%3)),'categories',jsonb_build_array('c'||(g%4),' ','c'||(g%4))),
      CASE WHEN g%13=0 THEN 'private' WHEN g%3=0 THEN 'unlisted' ELSE 'public' END,
      CASE WHEN g%19=0 THEN 'pending' WHEN g%11=0 THEN 'taken_down' ELSE 'approved' END,
      CASE WHEN g%10=0 THEN NULL WHEN g%7=0 THEN 'w'||(g-1) ELSE 'w'||g END,
      $3::timestamptz-make_interval(days=>g%90),CASE WHEN g%5=0 THEN '作者'||g END
    FROM generate_series(1,$1) g`,[W,A,anchor]);
  // Conversations match a work by source, by publication, by both, or by neither; publication ids may be blank or missing.
  await db.query(`INSERT INTO conversations(id,account_id,title,kind,work_snapshot,work_id)
    SELECT 'v'||g,'a'||(g%$2+1),'t','character',
      CASE g%5 WHEN 0 THEN '{"publication_id":""}'::jsonb WHEN 1 THEN '{}'::jsonb
        WHEN 2 THEN jsonb_build_object('publication_id','p'||(g%$3+1)) ELSE jsonb_build_object('publication_id','p'||((g*7)%$3+1)) END,
      CASE WHEN g%6=0 THEN NULL ELSE 'w'||(g%$3+1) END
    FROM generate_series(1,$1) g`,[C,A,W]);
  await db.query(`INSERT INTO messages(id,conversation_id,seq,role,content,active,created_at)
    SELECT 'm'||g,'v'||(g%$2+1),g,CASE WHEN g%2=0 THEN 'user' ELSE 'assistant' END,'hello',g%23<>0,
      $3::timestamptz-make_interval(mins=>(g*13)%57600) FROM generate_series(1,$1) g`,[M,C,anchor]);
  await db.query(`INSERT INTO product_usage_events(id,account_id,tenant_id,feature,source,result,duration_ms,created_at,publication_id)
    SELECT 'e'||g,'a'||(g%$2+1),CASE WHEN (g%$2+1)%17=0 THEN 'local-board-demo' ELSE 't'||((g%$2+1)%4) END,
      (ARRAY['conversation_turn','work_view','work_like','regenerate'])[g%4+1],'conversation',
      CASE WHEN g%10=0 THEN 'failure' ELSE 'success' END,g%3000,$4::timestamptz-make_interval(mins=>(g*7)%57600),'p'||(g%$3+1)
    FROM generate_series(1,$1) g`,[U,A,W,anchor]);
  await db.query(`INSERT INTO account_activity_days(account_id,day,active_ms) SELECT 'a'||a,($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date-d,60000*(1+(a+d)%30)
    FROM generate_series(1,$1) a,generate_series(0,45) d WHERE (a+d)%3=0`,[A,anchor]);
  await db.query(`INSERT INTO product_collections(id,account_id,publication_id) SELECT 'k'||g,'a'||(g%$2+1),'p'||((g*3)%$3+1)
    FROM generate_series(1,$1) g ON CONFLICT DO NOTHING`,[A*4,A,W]);
  await db.query(`INSERT INTO product_likes(account_id,target_type,target_id,like_count) SELECT 'a'||(g%$2+1),'publication','p'||((g*5)%$3+1),1+g%3
    FROM generate_series(1,$1) g ON CONFLICT DO NOTHING`,[A*3,A,W]);
  await db.query('ANALYZE');
  const repo=new PgDashboardRepository(db),to=new Date(anchor);
  const windows=[30,7,1].map(days=>[new Date(+to-days*86400e3),to] as const);
  const filters=[{scope:null},{scope:'t1'},{scope:null,tenant:'t2'},{scope:null,kind:'character'},{scope:null,moderation:'taken_down'},{scope:null,author:'a1'},{scope:null,tag:'t1'}];
  const out:Record<string,unknown>={};
  for(const [from,until] of windows) for(const f of filters){
    const key=`${from.toISOString()}|${JSON.stringify(f)}`;
    out['kpiDaily '+key]=(await repo.kpiDaily(f,from,until)).rows;
    for(const status of ['approved','taken_down']) out[`workRows ${status} ${key}`]=(await repo.workRows(f,status,from,until)).rows;
    out['cardRows '+key]=(await repo.cardRows(f,from,until)).rows;
  }
  writeFileSync(process.env.OUT??'/tmp/dashboard.json',JSON.stringify(out,null,1));
  const nonzero=(name:string,field:string)=>Object.entries(out).filter(([k])=>k.startsWith(name)).reduce((n,[,rows])=>n+(rows as Record<string,unknown>[]).filter(r=>Number(r[field])>0).length,0);
  console.log(`${Object.keys(out).length} results; nonzero active_works ${nonzero('kpiDaily','active_works')}, turns ${nonzero('workRows','conversation_turns')}, collections ${nonzero('workRows','collections')}, card uses ${nonzero('cardRows','uses')}`);
}finally{await db.close();await pg.close();}
