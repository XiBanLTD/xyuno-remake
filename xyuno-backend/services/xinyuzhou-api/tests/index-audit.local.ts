// Local-only index audit: migrate core, product and case schemas into a temporary database (loopback PG only),
// then list foreign keys without a covering index and indexes made redundant by a longer prefix.
// Run: env XYUNO_CASE_TEST_LOOPBACK=1 node --import tsx tests/index-audit.local.ts
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {Database} from '../src/data/database.js';
import {migrateComponent} from '../src/data/migrations/runner.js';
import {migrateCaseSchema} from '../src/data/cases/migrations.js';
const pg=await localCaseDatabase(),db=new Database(pg.config,'inventory'),cases=new Database(pg.config,'public');
try{
  await db.migrate();await db.transaction(c=>migrateComponent(c,'product'));await migrateCaseSchema(cases);
  const {rows:fks}=await db.query<{tbl:string;fk:string;cols:string;on_delete:string}>(`
    SELECT c.conrelid::regclass::text tbl,c.conname fk,
      (SELECT string_agg(a.attname,',' ORDER BY k.n) FROM unnest(c.conkey) WITH ORDINALITY k(att,n) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.att) cols,
      CASE c.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'a' THEN '' ELSE c.confdeltype::text END on_delete
    FROM pg_constraint c JOIN pg_namespace s ON s.oid=c.connamespace
    WHERE c.contype='f' AND s.nspname IN ('inventory','business_archive')
      AND NOT EXISTS (SELECT FROM pg_index i WHERE i.indrelid=c.conrelid
        AND (i.indkey::int2[])[0:cardinality(c.conkey)-1] @> c.conkey AND (i.indkey::int2[])[0:cardinality(c.conkey)-1] <@ c.conkey)
    ORDER BY 1,2`);
  console.log(`## foreign keys without a leading index: ${fks.length}`);
  for(const f of fks) console.log(`  ${f.tbl}(${f.cols})${f.on_delete?' ON DELETE '+f.on_delete:''}`);
  const {rows:dups}=await db.query<{tbl:string;short:string;long:string}>(`
    SELECT a.indrelid::regclass::text tbl,a.indexrelid::regclass::text short,b.indexrelid::regclass::text long
    FROM pg_index a JOIN pg_index b ON a.indrelid=b.indrelid AND a.indexrelid<>b.indexrelid
    JOIN pg_class ca ON ca.oid=a.indexrelid JOIN pg_namespace s ON s.oid=ca.relnamespace
    WHERE s.nspname IN ('inventory','business_archive') AND NOT a.indisunique AND a.indpred IS NULL AND b.indpred IS NULL
      AND a.indexprs IS NULL AND b.indexprs IS NULL AND a.indnatts<b.indnatts
      AND (b.indkey::int2[])[0:a.indnatts-1]=(a.indkey::int2[])[0:a.indnatts-1]
      AND ca.relam=(SELECT relam FROM pg_class WHERE oid=b.indexrelid) ORDER BY 1,2`);
  console.log(`\n## non-unique indexes covered by a longer index: ${dups.length}`);
  for(const d of dups) console.log(`  ${d.tbl}: ${d.short} ⊂ ${d.long}`);
  const {rows:idx}=await db.query<{tbl:string;def:string}>(`SELECT schemaname||'.'||tablename tbl,indexdef def FROM pg_indexes
    WHERE schemaname='business_archive' AND tablename IN ('work_orders','case_files','received_events','moderation_alerts','security_audit_records','frozen_moderation_jobs','work_order_notice_reads') ORDER BY 1,2`);
  console.log('\n## business_archive hot-table indexes');
  for(const i of idx) console.log(`  ${i.def.replace(/^CREATE (UNIQUE )?INDEX /,'$1')}`);
  const {rows:product}=await db.query<{def:string}>(`SELECT indexdef def FROM pg_indexes WHERE schemaname='inventory' AND tablename IN
    ('accounts','account_activity_days','account_activity','product_tickets','product_withdrawals','product_earnings','product_participations','product_orders',
     'messages','conversations','shared_works','generation_jobs','dashboard_online_snapshots','account_management','product_reports','product_reviews','product_creators') ORDER BY 1`);
  console.log('\n## inventory admin-read table indexes');
  for(const i of product) console.log(`  ${i.def.replace(/^CREATE (UNIQUE )?INDEX /,'$1').replace(/ ON inventory\./,' ON ').replace(/ USING btree/,'')}`);
}finally{await db.close();await cases.close();await pg.close();}
