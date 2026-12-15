import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {randomBytes,createHash} from 'node:crypto';
const require=createRequire(new URL('../../xyuno-backend/services/xinyuzhou-api/package.json',import.meta.url)),{Client}=require('pg');
const root=new URL('../../',import.meta.url),version=process.argv[2];if(!['v0','v1'].includes(version))throw Error('Expected v0 or v1');
const local=JSON.parse(readFileSync(new URL('.runtime/dev-admin/environment.json',root))),url=new URL(local.WEBAPP2_DATABASE_URL);
if(url.hostname!=='localhost'||!url.searchParams.get('host')?.startsWith('/private/tmp/xyuno-admin-pg-'))throw Error('Expected local development PostgreSQL');
url.pathname='/'+(version==='v0'?JSON.parse(readFileSync(new URL('.runtime/business-v0-local/baseline-metadata.json',root))).database:'xyuno_client_admin_history_20261117');
const ticket=version==='v0'?'ticket_cb761962-37aa-4cdf-9f02-f2efbf5c96bd':'ticket_d32b3350-c1ca-473f-a188-531be1052ebd';
const c=new Client({connectionString:url.href});await c.connect();try{
 await c.query('SET search_path=webapp2,public');
 if(version==='v1'){
  const {migrateComponent}=await import('../../xyuno-backend/services/xinyuzhou-api/dist/src/data/migrations/runner.js');
  await c.query('BEGIN');try{await migrateComponent(c,'product','webapp2');await c.query('COMMIT');}catch(error){await c.query('ROLLBACK');throw error;}
 }
 const tenant=(await c.query('SELECT a.tenant_id FROM product_tickets t JOIN accounts a ON a.id=t.account_id WHERE t.id=$1',[ticket])).rows[0]?.tenant_id;
 if(!tenant)throw Error('Missing fixed fixture tenant');
 const token='mk-ops-'+randomBytes(32).toString('hex'),digest=createHash('sha256').update(token).digest('hex'),id='operator_support_realtime_'+version;
 await c.query("INSERT INTO review_ticket_operators(id,tenant_id,digest,expires_at) VALUES($1,$2,$3,now()+interval '2 hours') ON CONFLICT(id) DO UPDATE SET digest=EXCLUDED.digest,tenant_id=EXCLUDED.tenant_id,expires_at=EXCLUDED.expires_at,disabled=false",[id,tenant,digest]);
 const file=new URL(`.runtime/business-v0-local/support-realtime-${version}.token`,root);writeFileSync(file,token+'\n',{mode:0o600});
 console.log(JSON.stringify({version,operator:id,tenant_id:tenant,ticket_id:ticket,token_file:file.pathname,expires:'2 hours'}));
}finally{await c.end();}
