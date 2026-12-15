import pg, {type PoolClient} from 'pg';
import type {Database} from '../database.js';
import {catalogDifferences,namespace,readCatalog} from './catalog.js';
import {components,componentMigrations,type Component,type Migration} from './manifest.js';
const journal='__xyuno_migrations';
type Entry={component:string;version:number;checksum:string;mode:string};
export type MigrationResult={component:string;version:number;mode:'installed'|'adopted'|'already-applied'};
const qualified=(schema:string)=>`"${namespace(schema)}"."${journal}"`;
async function journalExists(client:PoolClient,schema:string){return !!(await client.query<{relation:string|null}>('SELECT to_regclass($1) AS relation',[`${schema}.${journal}`])).rows[0]?.relation}
function validateEntries(entries:Entry[],migrations:readonly Migration[]){
 for(const row of entries){const expected=migrations.find(m=>m.component===row.component&&m.version===row.version);if(!expected)throw new Error(`Unknown migration version ${row.component}/${row.version}; use the matching release`);if(expected.checksum!==row.checksum)throw new Error(`Migration checksum mismatch ${row.component}/${row.version}`)}
}
/** Caller owns the original component transaction; this function never commits or opens another connection. */
export async function applyMigrations(client:PoolClient,schema:string,migrations:readonly Migration[]):Promise<MigrationResult[]>{
 namespace(schema);if(!migrations.length)return [];
 if(migrations[0].version!==1)throw new Error('Migration manifest must start at version 1');
 for(let i=1;i<migrations.length;i++)if(migrations[i].component!==migrations[0].component||migrations[i].version!==migrations[i-1].version+1)throw new Error('Migration manifest must have consecutive versions for one component');
 await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${schema}:migration-journal`]);
 if(!await journalExists(client,schema))await client.query(`CREATE TABLE ${qualified(schema)} (component text NOT NULL, version integer NOT NULL CHECK(version>0), checksum text NOT NULL, mode text NOT NULL CHECK(mode IN ('installed','adopted')), applied_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(component,version))`);
 const entries=(await client.query<Entry>(`SELECT component,version,checksum,mode FROM ${qualified(schema)} WHERE component=$1 ORDER BY version`,[migrations[0].component])).rows;
 validateEntries(entries,migrations);
 let gap=false;for(const m of migrations){if(!entries.some(e=>e.version===m.version))gap=true;else if(gap)throw new Error(`Migration history has a gap for ${m.component}`)}
 const results:MigrationResult[]=[];
 for(const migration of migrations){
  if(entries.some(e=>e.version===migration.version)){results.push({component:migration.component,version:migration.version,mode:'already-applied'});continue}
  let mode:'installed'|'adopted'='installed';
  if(migration.baseline){
   const exists=(await client.query<{name:string}>(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind='r' AND c.relname=ANY($2::text[])`,[schema,migration.baseline.tables])).rows;
   if(exists.length){
    const oldPath=(await client.query<{search_path:string}>('SHOW search_path')).rows[0].search_path;
    await client.query("SELECT set_config('search_path',$1,true)",[`"${schema}", public`]);
    // Billing catalog was frozen while the business schema was visible, so billing references remain qualified.
    if(migration.baseline.sourceSchema==='billing')await client.query("SELECT set_config('search_path',$1,true)",['pg_catalog']);
    const actual=await readCatalog(client,schema);
    await client.query("SELECT set_config('search_path',$1,true)",[oldPath]);
    let adoptionCatalog = migration.baseline.catalog;
    // Core's acknowledged reporting increment adds a trigger to accounts, which
    // is also checked by the product baseline. Validate that real additive state
    // rather than demanding the original pre-increment trigger list.
    if (migration.component === 'product') {
     const coreEntries=(await client.query<Entry>(`SELECT component,version,checksum,mode FROM ${qualified(schema)} WHERE component='core' ORDER BY version`)).rows;
     validateEntries(coreEntries,componentMigrations('core',schema));
     if(coreEntries.some(entry=>entry.version===8)) adoptionCatalog={...adoptionCatalog,tables:adoptionCatalog.tables.map(table=>table.name==='accounts'?{...table,triggers:[...table.triggers,{name:'client_reporting_accounts',definition:`CREATE TRIGGER client_reporting_accounts AFTER INSERT OR UPDATE ON ${migration.baseline!.sourceSchema}.accounts FOR EACH ROW EXECUTE FUNCTION client_reporting_invalidate()`}].sort((a,b)=>String(a.name).localeCompare(String(b.name)))}:table)};
    }
    const differences=catalogDifferences(adoptionCatalog,actual,migration.baseline.sourceSchema,schema);
    if(differences.length)throw new Error(`Cannot adopt ${migration.component} baseline: ${differences.slice(0,12).join('; ')}`);
    mode='adopted';
   }
  }
  if(mode==='installed')for(const sql of migration.statements)await client.query(sql);
  await client.query(`INSERT INTO ${qualified(schema)}(component,version,checksum,mode) VALUES($1,$2,$3,$4)`,[migration.component,migration.version,migration.checksum,mode]);
  results.push({component:migration.component,version:migration.version,mode});
 }
 return results;
}
export async function migrateComponent(client:PoolClient,component:Component,schema?:string){
 const target=schema??(await client.query<{schema:string}>('SELECT current_schema() AS schema')).rows[0]?.schema;
 if(!target)throw new Error('Migration requires an explicit schema');
 return applyMigrations(client,target,componentMigrations(component,target));
}
export function migrateConnection(connection:Database|PoolClient,component:Component,schema?:string):Promise<MigrationResult[]>{
 return 'transaction' in connection?connection.transaction(client=>migrateComponent(client,component,schema)):migrateComponent(connection,component,schema);
}
/** Serializes the old six separate commit boundaries without combining them into a transaction. */
export async function withMigrationLock<T>(db:Database,operation:(checkOwnership:()=>Promise<void>)=>Promise<T>):Promise<T>{
 // A waiting migration must not consume the component's four-slot business pool.
 const client=new pg.Client({...db.pool.options,application_name:`xyuno-migration:${db.schema}`});let lost=false;
 client.on('error',()=>{lost=true});client.on('end',()=>{lost=true});
 const checkOwnership=async()=>{if(lost)throw new Error('Migration coordination connection lost; verify history before retrying');try{await client.query('SELECT 1')}catch{lost=true;throw new Error('Migration coordination connection lost; verify history before retrying')}};
 try{await client.connect();await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[`${db.schema}:migrations`]);const result=await operation(checkOwnership);await checkOwnership();return result}
 finally{await client.end().catch(()=>{})}
}

export async function assertMigrations(db:Database,{email=false,billing='billing'}:{email?:boolean;billing?:string}={}){
 const client=await db.connect();
 try{
  for(const schema of new Set([db.schema,namespace(billing)])){
   if(!await journalExists(client,schema))throw Object.assign(new Error(`Schema ${schema} has no migration history; run migration first`),{code:'MIGRATION_HISTORY_MISSING'});
   const entries=(await client.query<Entry>(`SELECT component,version,checksum,mode FROM ${qualified(schema)} ORDER BY component,version`)).rows;
   const required=components.filter(c=>(c==='billing'?schema===billing:schema===db.schema)&&(c!=='email'||email));
   const all=components.flatMap(c=>componentMigrations(c,schema));validateEntries(entries,all);
   for(const c of required)for(const m of componentMigrations(c,schema))if(!entries.some(e=>e.component===c&&e.version===m.version))throw Object.assign(new Error(`Missing migration ${c}/${m.version}; run migration first`),{code:`MIGRATION_REQUIRED_${c.toUpperCase()}_${m.version}`});
  }
 }finally{client.release()}
}
