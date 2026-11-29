import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import pg from 'pg';
const identity=process.env.RELEASE_DATABASE_IDENTITY;
const role=process.env.RELEASE_ROLE;
const version=process.env.RELEASE_VERSION;
const action=process.argv[2] || 'serve';
const image=JSON.parse(readFileSync(new URL('./release.json',import.meta.url),'utf8'));
if(version!==image.version || !image.roles.split(',').includes(role))throw Error('Runtime version/role differs from fixed image release');
if(!identity || !['v0_orders','v1_client','v1_business','v1_platform'].includes(identity) || !role || !['client','business','platform','orders','worker'].includes(role) || !['v0','v1'].includes(version!) || !identity.startsWith(version+'_')) throw Error('Invalid fixed release identity');
if((role==='orders' && identity!=='v0_orders') || (role==='platform' && identity!=='v1_platform') || (role==='business' && identity!=='v1_business') || (['client','worker'].includes(role) && identity!=='v1_client')) throw Error('Release role/database mismatch');
if(!['serve','migrate','stage-archive'].includes(action) || (action==='stage-archive' && role!=='client')) throw Error('Unknown release action');
const target=process.env.RELEASE_TARGET_ID;
if(!target || !target.startsWith(version+'-')) throw Error('Version-bound target ID required');
const user='xyuno_'+identity+'_'+(action==='serve'?'run':'migrate');
const password=readFileSync('/run/secrets/database_password','utf8').trim();
const connection={host:'postgres',port:5432,database:'xyuno_'+identity,user,password};
const pool=new pg.Pool(connection);
try {
 const {rows:[actual]}=await pool.query('SELECT current_database() AS database,current_user AS role,(SELECT identity FROM release_guard.identity WHERE singleton) AS identity');
 if(actual.database!==connection.database || actual.role!==user || actual.identity!==identity) throw Error('Release database ownership mismatch');
} finally { await pool.end(); }
// No DSNs or secrets are emitted. This check precedes all application imports.
console.log(JSON.stringify({version,target,identity,role,action,database:connection.database,user}));
const url=new URL('postgresql://postgres');url.username=user;url.password=password;url.pathname='/'+connection.database;
process.env.WEBAPP2_DATABASE_URL=url.href;
process.env.CLIENT_DATABASE_URL=identity==='v1_client'?url.href:'';
process.env.BUSINESS_ADMIN_DATABASE_URL=['v1_business','v0_orders'].includes(identity)?url.href:'';
if(role==='platform') {
 const rootToken=readFileSync('/run/secrets/root_token','utf8').trim();
 const config={postgres:connection,rootToken,secrets:[password],bootstrap:{settings:{},voices:[],clientUrl:process.env.RELEASE_CLIENT_ORIGIN,promptVariable:'prompt',configuredSnCount:0}};
 process.env.SERVICE_ADMIN_CONFIG='/tmp/service-admin.json';
 writeFileSync(process.env.SERVICE_ADMIN_CONFIG,JSON.stringify(config),{mode:0o600});
}
if(action==='stage-archive') {
 const {Database}=await import('../vendor/xinyuzhou-api/src/data/database.ts');
 const {stageCaseArchives}=await import('../vendor/xinyuzhou-api/src/data/case-delivery/backfill.ts');
 const db=new Database(url.href,'webapp2');
 try{console.log(JSON.stringify(await stageCaseArchives(db)));}finally{await db.close();}
} else if(action==='migrate') {
 if(identity==='v1_client') await import('../vendor/xinyuzhou-api/src/runtime/migration-main.ts');
 else if(identity==='v1_business') {
  const {migrateBusinessCases}=await import('../vendor/xinyuzhou-api/src/runtime/business-case-migration.ts');await migrateBusinessCases(url.href);
 } else if(identity==='v0_orders') {
  const {Database}=await import('../vendor/xinyuzhou-api/src/data/database.ts');
  const {initializeV0Archive}=await import('../vendor/xinyuzhou-api/src/data/cases/v0-source.ts');
  const db=new Database(url.href,'public');try{await initializeV0Archive(db,{targetId:target,origin:process.env.V0_LEGACY_API!,management:process.env.V0_LEGACY_AUTH!});}finally{await db.close();}
 } else {
  const database=new pg.Pool(connection);
  try {
   const sql=readFileSync(new URL('./platform.sql',import.meta.url),'utf8');
   const checksum=createHash('sha256').update(sql).digest('hex');
   await database.query('CREATE TABLE IF NOT EXISTS release_guard.migrations(name text PRIMARY KEY, checksum text NOT NULL)');
   const {rows}=await database.query("SELECT checksum FROM release_guard.migrations WHERE name='platform-local-baseline'");
   if(rows.length && rows[0].checksum!==checksum)throw Error('Platform baseline checksum mismatch');
   if(!rows.length) {await database.query('BEGIN');try{await database.query(sql);await database.query('INSERT INTO release_guard.migrations VALUES($1,$2)',['platform-local-baseline',checksum]);await database.query('COMMIT');}catch(e){await database.query('ROLLBACK');throw e;}}
   const {migrateAdminAuth}=await import('../src/data/admin-auth-migration.ts');await migrateAdminAuth(database);
  } finally {await database.end();}
 }
 if(process.exitCode) throw Error('Application migration failed');
 const grant=new pg.Pool(connection);
 try {
  const runtime='xyuno_'+identity+'_run';
  const {rows}=await grant.query("SELECT nspname FROM pg_namespace WHERE nspowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AND nspname<>'release_guard'");
  for(const {nspname} of rows) {
   if(!/^[a-z][a-z0-9_]*$/.test(nspname))throw Error('Unexpected migration schema');
   await grant.query(`GRANT USAGE ON SCHEMA "${nspname}" TO "${runtime}"`);
   await grant.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA "${nspname}" TO "${runtime}"`);
   await grant.query(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA "${nspname}" TO "${runtime}"`);
  }
  if(identity==='v0_orders')await grant.query(`REVOKE INSERT,UPDATE,DELETE ON business_archive.source_identity FROM "${runtime}"`);
  for(const {nspname} of rows) {
   const journals=await grant.query("SELECT tablename FROM pg_tables WHERE schemaname=$1 AND tablename IN ('migrations','__xyuno_migrations','admin_auth_migrations')",[nspname]);
   for(const {tablename} of journals.rows)await grant.query(`REVOKE INSERT,UPDATE,DELETE ON "${nspname}"."${tablename}" FROM "${runtime}"`);
  }
  // Public schema is owned by pg_database_owner on PG17, but case schemas own data.
  await grant.query(`GRANT USAGE ON SCHEMA public TO "${runtime}"`);
 } finally {await grant.end();}
} else if(role==='orders') await import('./orders.ts');
else if(role==='platform') await import('../src/runtime/main.ts');
else {
 const {main}=await import('../vendor/xinyuzhou-api/src/runtime/server.ts');
 if(role==='business') {const server=main('business-admin');await server.business.ready;}
 else {
  const {localAssetStorage}=await import('../vendor/xinyuzhou-api/backend/assets/local-storage.mjs');
  const origin=process.env.RELEASE_PUBLIC_ORIGIN!;
  if(origin!=='http://v1.localhost:22801')throw Error('Unregistered private asset public origin');
  const storage=localAssetStorage({directory:'/data/assets',origin:'http://127.0.0.1:22801',secret:readFileSync('/run/secrets/asset_signing','utf8').trim()});
  const assets={...storage,sign:async(key:string)=>(await storage.sign(key)).replace('http://127.0.0.1:22801',origin)};
  if(role==='worker') {
   const {createBusinessApi}=await import('../vendor/xinyuzhou-api/src/runtime/application.ts');
   const {serviceConfig}=await import('../vendor/xinyuzhou-api/src/runtime/config.ts');
   const app=createBusinessApi({...serviceConfig(),schema:'webapp2',role:'worker',assetStorage:assets});
   await app.ready;
   for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{void app.close();});
  } else {
   const server=main('client',assets);
   const handler=server.listeners('request')[0];server.removeAllListeners('request');
   server.on('request',async(req,res)=>{try{if(await storage.serve(req,res))return;}catch{res.writeHead(503);res.end();return;}handler.call(server,req,res);});
   await server.business.ready;
  }
 }
}
