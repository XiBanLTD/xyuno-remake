import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../../src/data/database.js';
import { migrateComponent } from '../../src/data/migrations/runner.js';
import { PgDashboardRepository } from '../../src/data/repositories/product-dashboard.js';
import { calculateDashboard } from '../../src/business/product/dashboard.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('published character rankings count scoped period views and active user messages without merging names', async t => {
 const pg=temporaryPostgres(),db=new Database(pg.config,'dashboard_cards');
 t.after(async()=>{await db.close();await pg.close();});
 await db.migrate();await db.transaction(c=>migrateComponent(c,'product'));
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','ta','a'),('b','tb','b'),('fixture','local-board-demo','fixture')");
 await db.query(`INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status,source_work_id)
  VALUES('p1','a','character','同名','{}','public','approved','source'),('p2','a','character','同名','{}','unlisted','approved','source'),
  ('other','b','character','其他租户','{}','public','approved',null),('story','a','story','故事','{}','public','approved',null),
  ('private','a','character','私有','{}','private','approved',null),('pending','a','character','待审核','{}','public','pending',null)`);
 await db.query(`INSERT INTO product_usage_events(id,account_id,tenant_id,feature,source,result,duration_ms,publication_id,created_at) VALUES
  ('e1','a','ta','work_view','discovery','success',0,'p1','2026-01-05'),('e2','a','ta','work_view','discovery','success',0,'p1','2026-01-06'),
  ('e3','a','ta','work_view','discovery','success',0,'p2','2026-01-05'),('fail','a','ta','work_view','discovery','failure',0,'p2','2026-01-05'),
  ('old','a','ta','work_view','discovery','success',0,'p2','2025-01-05'),('cross','b','tb','work_view','discovery','success',0,'p2','2026-01-05'),
  ('demo','fixture','local-board-demo','work_view','discovery','success',0,'p2','2026-01-05')`);
 await db.query(`INSERT INTO conversations(id,account_id,work_id,title,kind,work_snapshot) VALUES
  ('c1','a','source','会话','character','{"publication_id":"p1"}'),('c2','a','source','会话','character','{"publication_id":"p2"}'),
  ('legacy','a','source','无唯一发布归属','character','{}'),('c3','b','source','跨租户','character','{"publication_id":"p2"}')`);
 await db.query(`INSERT INTO messages(id,conversation_id,seq,role,content,active,created_at) VALUES
  ('m1','c1',1,'user','1',true,'2026-01-05'),('m2','c2',1,'user','1',true,'2026-01-05'),('m3','c2',2,'user','2',true,'2026-01-06'),
  ('inactive','c2',3,'user','3',false,'2026-01-06'),('assistant','c2',4,'assistant','4',true,'2026-01-06'),
  ('old','c2',5,'user','5',true,'2025-01-06'),('ambiguous','legacy',1,'user','不归属',true,'2026-01-06'),('cross','c3',1,'user','1',true,'2026-01-06')`);
 const query={view:'overview',range:'custom',from:'2026-01-01T00:00:00Z',to:'2026-01-10T00:00:00Z'};
 const board=await calculateDashboard(new PgDashboardRepository(db),{scope:'ta',query});
 assert.deepEqual(board.cards_top.map(({id,views,uses})=>({id,views,uses})),[{id:'p1',views:2,uses:1},{id:'p2',views:1,uses:2}]);
 assert.deepEqual(board.cards_top_by_usage.map(r=>r.id),['p2','p1']);
 assert.equal(board.card_metrics_version,1);
 const repository=new PgDashboardRepository(db);
 assert.deepEqual((await repository.cardRows({scope:'ta',kind:'story'},new Date(query.from),new Date(query.to))).rows,[]);
 assert.deepEqual((await repository.cardRows({scope:'tb'},new Date(query.from),new Date(query.to))).rows.map(r=>r.id),['other']);
 // Work metrics match either key, once per message even if both keys match.
 const start=new Date(query.from), end=new Date(query.to);
 const works=await repository.workRows({scope:'ta',kind:'character'},'approved',start,end);
 assert.deepEqual(works.rows.map(r=>[r.id,r.conversation_turns]),[['p1',5],['p2',5]]);
 // Only an unambiguous legacy source may supply missing publication attribution.
 await db.query("INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status,source_work_id) VALUES('p3','a','character','独立作品','{}','public','approved','unique')");
 await db.query("INSERT INTO conversations(id,account_id,work_id,title,kind,work_snapshot) VALUES('c4','a','unique','旧会话','character','{}')");
 await db.query(`INSERT INTO messages(id,conversation_id,seq,role,content,created_at) VALUES
   ('first','c4',1,'user','1',$1),('last','c4',2,'user','2',$2)`,[start,end]);
 const cards=await repository.cardRows({scope:'ta',workName:'独立作品'},start,end);
 assert.deepEqual(cards.rows.map(r=>[r.id,r.views,r.uses]),[['p3',0,2]]);
});
