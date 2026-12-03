import {readFileSync,realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {Database} from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.js';
import {PgProvenanceStore} from '../../xyuno-backend/services/xinyuzhou-api/src/data/content-provenance/repository.js';

const root=resolve(import.meta.dirname,'../..');
const host=realpathSync(readFileSync(resolve(root,'.runtime/dev-admin/socket-path'),'utf8').trim());
if(!/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/.test(host))throw Error('Refusing non-local development PostgreSQL');
if(!process.argv.includes('--apply'))throw Error('Explicit --apply required; --limit=1 validates the first sample, --all registers the remaining local records');
const all=process.argv.includes('--all');
const limitArg=process.argv.find(arg=>arg.startsWith('--limit='));
const limit=all?Infinity:Number(limitArg?.slice(8));
if(!(limit>0&&Number.isInteger(limit)||all))throw Error('Choose --limit=N or --all');
const db=new Database({host,user:'postgres',database:'xyuno_client_admin_history_20261117',port:5432},'webapp2');
try{
 const location=(await db.query<{directory:string;address:string|null}>("SELECT current_setting('data_directory') directory,inet_server_addr() address")).rows[0];
 if(location.address!==null||realpathSync(location.directory)!==realpathSync(resolve(root,'.runtime/dev-admin/pgdata')))throw Error('Unexpected development database location');
 await db.migrate();
 const store=new PgProvenanceStore(db,'阿里云历史快照（2026-11-17）'),scope={superadmin:true};
 let processed=0;
 while(processed<limit){
  const listed=await store.list(scope,{content_type:'text',attachment_status:'unlinked',page_size:String(Math.min(100,limit-processed)),page:'1'});
  if(!listed.items.length)break;
  await db.transaction(async client=>{
   for(const row of listed.items){
    if(createHash('sha256').update(row.content).digest('hex')!==row.content_hash)throw Error('Source content hash mismatch');
    // Preserve PostgreSQL's microsecond timestamp; pg's JS Date decoder rounds it.
    await client.query(`SELECT register_content_output($1,$2,$3,$4,$5,$6,
     COALESCE((SELECT created_at FROM content_provenance_records WHERE id=$1 AND tenant_id=$2 AND account_id=$3),
      (SELECT j.created_at FROM generation_jobs j JOIN accounts a ON a.id=j.account_id WHERE j.id=$4 AND j.account_id=$3 AND a.tenant_id=$2)),$7)`,
     [row.id,row.tenant_id,row.account_id,row.job_id,row.step_name,row.content,row.metadata?.ProduceID??null]);
   }
  });
  processed+=listed.items.length;
  console.log(JSON.stringify({processed,batch:listed.items.length}));
 }
 if(process.argv.includes('--repair-source-time')){
  const repaired=await db.query(`WITH source AS(
   SELECT tenant_id,account_id,job_id,step_name,content_hash,created_at FROM content_provenance_records
   UNION ALL SELECT a.tenant_id,j.account_id,j.id,s.name,encode(sha256(convert_to(s.result->>'text','UTF8')),'hex'),j.created_at
    FROM generation_jobs j JOIN generation_steps s ON s.job_id=j.id JOIN accounts a ON a.id=j.account_id
    WHERE j.status='completed' AND s.name='answer' AND nullif(s.result->>'text','') IS NOT NULL
     AND NOT EXISTS(SELECT FROM content_provenance_records r WHERE r.job_id=j.id AND r.step_name=s.name)
  ) UPDATE content_output_assets o SET original_created_at=s.created_at FROM source s
   WHERE o.tenant_id=s.tenant_id AND o.account_id=s.account_id AND o.job_id=s.job_id AND o.step_name=s.step_name
    AND o.content_hash=s.content_hash AND o.original_created_at IS DISTINCT FROM s.created_at`);
  console.log(JSON.stringify({source_time_precision_corrected:repaired.rowCount}));
 }
 const stats=(await db.query('SELECT count(*) attachments,sum(byte_size) stored_bytes,min(registered_at) first_registration,max(registered_at) last_registration FROM content_output_assets')).rows[0];
 console.log(JSON.stringify({processed,...stats}));
}finally{await db.close();}
