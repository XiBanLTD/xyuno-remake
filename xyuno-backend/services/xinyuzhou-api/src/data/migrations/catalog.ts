import type { PoolClient } from 'pg';
export type CatalogRow = Record<string, unknown>;
export interface CatalogTable { schema:string; name:string; columns:CatalogRow[]; constraints:CatalogRow[]; indexes:CatalogRow[]; triggers:CatalogRow[]; issues?:string[] }
export interface Catalog { tables:CatalogTable[]; functions:CatalogRow[]; sequences:CatalogRow[] }
export function namespace(value:string):string { if(!/^[a-z][a-z0-9_]{0,62}$/.test(value))throw new Error('Invalid migration schema');return value; }
/** Read definitions, never row data, sequence positions, credentials or function results. */
export async function readCatalog(client:PoolClient,schema:string):Promise<Catalog>{
 namespace(schema);
 const tables=(await client.query<{schema:string;name:string;oid:number;persistence:string;row_security:boolean;force_row_security:boolean}>(`SELECT n.nspname AS schema,c.relname AS name,c.oid,c.relpersistence AS persistence,c.relrowsecurity AS row_security,c.relforcerowsecurity AS force_row_security FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind='r' ORDER BY c.relname`,[schema])).rows;
 const result:CatalogTable[]=[];
 for(const t of tables){
  const columns=(await client.query(`SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS not_null,pg_get_expr(d.adbin,d.adrelid) AS default,a.attidentity AS identity FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,[t.oid])).rows;
  const constraints=(await client.query(`SELECT conname AS name,contype AS kind,pg_get_constraintdef(oid) AS definition,condeferrable AS deferrable,condeferred AS deferred,convalidated AS __validated FROM pg_constraint WHERE conrelid=$1 ORDER BY conname`,[t.oid])).rows;
  const indexes=(await client.query(`SELECT i.relname AS name,pg_get_indexdef(i.oid) AS definition,ix.indisprimary AS primary,ix.indisunique AS unique,ix.indisvalid AS __valid,ix.indisready AS __ready FROM pg_index ix JOIN pg_class i ON i.oid=ix.indexrelid WHERE ix.indrelid=$1 ORDER BY i.relname`,[t.oid])).rows;
  const triggers=(await client.query(`SELECT tgname AS name,pg_get_triggerdef(oid) AS definition,tgenabled AS __enabled FROM pg_trigger WHERE tgrelid=$1 AND NOT tgisinternal ORDER BY tgname`,[t.oid])).rows;
  const issues=[...constraints.filter(c=>!c.__validated).map(c=>`constraint ${c.name} is not validated`),...indexes.filter(i=>!i.__valid||!i.__ready).map(i=>`index ${i.name} is not valid/ready`),...triggers.filter(g=>g.__enabled!=='O').map(g=>`trigger ${g.name} is not normally enabled`),...(t.persistence!=='p'?['table is not persistent']:[]),...(t.row_security||t.force_row_security?['unexpected row security']:[])];
  result.push({schema:t.schema,name:t.name,columns,constraints:constraints.map(({__validated,...r})=>r),indexes:indexes.map(({__valid,__ready,...r})=>r),triggers:triggers.map(({__enabled,...r})=>r),issues});
 }
 const functions=(await client.query(`SELECT n.nspname AS schema,p.proname AS name,pg_get_function_identity_arguments(p.oid) AS arguments,pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 ORDER BY p.proname,arguments`,[schema])).rows;
 const sequences=(await client.query(`SELECT schemaname AS schema,sequencename AS name,data_type,start_value,min_value,max_value,increment_by,cycle,cache_size FROM pg_sequences WHERE schemaname=$1 ORDER BY sequencename`,[schema])).rows;
 return {tables:result,functions,sequences};
}
function canonical(value:unknown,source:string,target:string):string{
 const normalize=(v:unknown):unknown=>{
  if(typeof v==='string')return v===source?target:v.replace(new RegExp('\\b'+source+'(?=\\.|;)','g'),target).replace("SET search_path TO '"+source+"'","SET search_path TO '"+target+"'");
  if(Array.isArray(v))return v.map(normalize);
  if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,item])=>[k,normalize(item)]));
  return v;
 };
 return JSON.stringify(normalize(value));
}
/** Existing business objects must match the frozen legacy catalog before adoption. */
export function catalogDifferences(expected:Catalog,actual:Catalog,sourceSchema:string,schema:string):string[]{
 const differences:string[]=[];
 for(const table of expected.tables){
  const found=actual.tables.find(t=>t.name===table.name);
  if(!found){differences.push(`missing table ${schema}.${table.name}`);continue}
  for(const issue of found.issues??[])differences.push(`${schema}.${table.name} ${issue}`);
  for(const part of ['columns','constraints','indexes','triggers'] as const){
   // PostgreSQL <=17 represents NOT NULL only in attnotnull; >=18 also has contype n.
   // ALTER ADD COLUMN histories can produce the same named fields in a different
   // physical order. Compare their definitions by name without mutating the frozen
   // catalog (and therefore its checksum). Index/constraint key order stays exact.
   const comparable=(rows:CatalogRow[])=>part==='columns'
    ? [...rows].sort((a,b)=>String(a.name).localeCompare(String(b.name)))
    : part==='constraints'?rows.filter(c=>c.kind!=='n'):rows;
   const before=comparable(table[part]);
   const after=comparable(found[part]);
   if(canonical(before,sourceSchema,schema)!==canonical(after,schema,schema))differences.push(`${schema}.${table.name} ${part} differ`);
  }
 }
 for(const item of expected.functions){const found=actual.functions.find(f=>f.name===item.name&&f.arguments===item.arguments);if(!found||canonical(item,sourceSchema,schema)!==canonical(found,schema,schema))differences.push(`${schema}.${String(item.name)} function differs`)}
 for(const item of expected.sequences){const found=actual.sequences.find(s=>s.name===item.name);if(!found||canonical(item,sourceSchema,schema)!==canonical(found,schema,schema))differences.push(`${schema}.${String(item.name)} sequence differs`)}
 return differences;
}
