import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {temporaryPostgres} from '../tests/helpers/postgres.mjs';
const root=new URL('../',import.meta.url), out=new URL('../../../docs/records/orm-completion-20261117/',import.meta.url);
const sourceFiles=['backend/db/schema.sql','backend/auth/email-schema.sql','backend/product/schema.sql','backend/billing/002_billing.sql','src/data/repositories/admin-control-schema.ts','backend/migrations/0001-browser-sessions.sql'];
const sources=sourceFiles.map(path=>({path,sha256:createHash('sha256').update(readFileSync(new URL(path,root))).digest('hex')}));
const temp=temporaryPostgres();const client=new pg.Client(temp.config);await client.connect();
try{
 await client.query('CREATE SCHEMA inventory; SET search_path=inventory,public');
 for(const source of sourceFiles.slice(0,4))await client.query(readFileSync(new URL(source,root),'utf8'));
 const control=readFileSync(new URL(sourceFiles[4],root),'utf8');for(const s of control.matchAll(/`([^`]+)`|'(CREATE INDEX[^']+)'/gs))await client.query(s[1]??s[2]);
 await client.query(readFileSync(new URL(sourceFiles[5],root),'utf8'));
 const q=async(sql)=> (await client.query(sql)).rows;
 const tables=await q(`SELECT n.nspname AS schema,c.relname AS name,c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('inventory','billing') AND c.relkind='r' ORDER BY n.nspname,c.relname`);
 for(const t of tables){
  t.columns=await q(`SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS not_null,pg_get_expr(d.adbin,d.adrelid) AS default,a.attidentity AS identity FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=${t.oid} AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`);
  t.constraints=await q(`SELECT conname AS name,contype AS kind,pg_get_constraintdef(oid) AS definition,condeferrable AS deferrable,condeferred AS deferred FROM pg_constraint WHERE conrelid=${t.oid} ORDER BY conname`);
  t.indexes=await q(`SELECT i.relname AS name,pg_get_indexdef(i.oid) AS definition,ix.indisprimary AS primary,ix.indisunique AS unique FROM pg_index ix JOIN pg_class i ON i.oid=ix.indexrelid WHERE ix.indrelid=${t.oid} ORDER BY i.relname`);
  t.triggers=await q(`SELECT tgname AS name,pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid=${t.oid} AND NOT tgisinternal ORDER BY tgname`);delete t.oid;
 }
 const functions=await q(`SELECT n.nspname AS schema,p.proname AS name,pg_get_function_identity_arguments(p.oid) AS arguments,pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('inventory','billing') ORDER BY n.nspname,p.proname,arguments`);
 const sequences=await q(`SELECT schemaname AS schema,sequencename AS name,data_type,start_value,min_value,max_value,increment_by,cycle,cache_size FROM pg_sequences WHERE schemaname IN ('inventory','billing') ORDER BY schemaname,sequencename`);
 const inventory={generatedAt:new Date().toISOString(),businessSchema:'inventory (runtime search_path, not hardcoded)',sources,tables,functions,sequences};mkdirSync(out,{recursive:true});writeFileSync(new URL('schema-inventory.json',out),JSON.stringify(inventory,null,2)+'\n');
 const lines=['# Client / Business 数据对象盘点','','只执行源码DDL到全新、Unix socket隔离的临时PostgreSQL；未连接业务库。业务schema使用 inventory代表运行时search_path，billing保持固定schema。','','## 汇总','',`- ${tables.length}张表，${tables.reduce((n,t)=>n+t.columns.length,0)}个字段，${functions.length}个函数，${sequences.length}个序列。`,`- ${tables.reduce((n,t)=>n+t.constraints.length,0)}项约束，${tables.reduce((n,t)=>n+t.indexes.length,0)}个索引（含主键/唯一约束索引），${tables.reduce((n,t)=>n+t.triggers.length,0)}个用户触发器。`,'- 当前schema目录仅5个表投影，不足以描述数据库对象。','- SQLite migrated_workspaces是历史冻结标记，继续保留node:sqlite事务，不转换到PG/Drizzle。','','## DDL来源','',...sources.map(s=>`- \`${s.path}\`：\`${s.sha256}\``),'','## 表与字段',''];
 for(const t of tables){lines.push(`### ${t.schema==='inventory'?'business':t.schema}.${t.name}`,'','| 字段 | 类型 | NOT NULL | 默认值 |','| --- | --- | --- | --- |',...t.columns.map(c=>`| ${c.name} | ${c.type} | ${c.not_null} | ${c.default??'—'} |`),'','约束：',...t.constraints.map(c=>`- \`${c.name}\`: \`${c.definition}\``),'','索引：',...t.indexes.map(i=>`- \`${i.definition}\``),'',...t.triggers.map(x=>`触发器：\`${x.definition}\``),'');}
 lines.push('## 保留SQL函数','',...functions.map(f=>`- ${f.schema}.${f.name}(${f.arguments})`),'','完整对象定义与校验用快照见同目录 schema-inventory.json。');writeFileSync(new URL('schema-inventory.md',out),lines.join('\n')+'\n');console.log(JSON.stringify({tables:tables.length,columns:tables.reduce((n,t)=>n+t.columns.length,0),functions:functions.length,sequences:sequences.length}));
}finally{await client.end();temp.close()}
