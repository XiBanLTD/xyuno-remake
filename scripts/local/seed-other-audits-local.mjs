// Local development audit history only. No remote calls, workers, credentials or ledger changes.
// Default: --dry-run. Explicit --apply inserts only terminal history and naturalizes known synthetic copy.
import {readFile,mkdir,writeFile,realpath} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../../',import.meta.url));
const require=createRequire(new URL('../../xyuno-backend/services/xinyuzhou-api/package.json',import.meta.url));
const {Client}=require('pg');
assert.ok(process.argv.slice(2).every(a=>['--apply','--dry-run'].includes(a)));
const apply=process.argv.includes('--apply'),batch='other-audits-20261203-v1',prefix='seed_other_audit_20261203_',actor=prefix+'operator';
const socket=(await readFile(root+'.runtime/dev-admin/socket-path','utf8')).trim();
assert.match(socket,/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
async function connect(database){const c=new Client({host:socket,user:'postgres',database});await c.connect();const id=(await c.query("SELECT current_database() database,current_setting('data_directory') directory,inet_server_addr() address")).rows[0];assert.equal(id.database,database);assert.equal(id.address,null);assert.equal(await realpath(id.directory),await realpath(root+'.runtime/dev-admin/pgdata'));return c;}
const audit=await connect('xyuno_security_audit_local'),platform=await connect('xyuno_service_admin_local');
const directory=root+'.runtime/other-audit-examples-20261203';
const oldContent='请检查这段联系信息：13800000000（虚构占位号码）。';
const newContent='请检查这段联系信息：13800000000，判断是否需要隐藏部分数字。';
const condition="raw#>>'{provenance,kind}'='synthetic' AND raw#>>'{provenance,batch}'='audit-20261202-v1' AND content=$1";
const hash=v=>createHash('sha256').update(v).digest('hex');
const subjects=['晨间阅读','星海向导','晚间故事','城市漫步','校园电台','旅行随记'];
async function snapshot(){
 const result={security:(await audit.query(`SELECT count(*)::int count,md5(coalesce(string_agg(md5(row_to_json(t)::text),'' ORDER BY id),'')) digest FROM business_archive.security_audit_records t WHERE NOT(COALESCE(raw#>>'{provenance,kind}','')='synthetic' AND COALESCE(raw#>>'{provenance,batch}','')='audit-20261202-v1' AND content=ANY($1::text[]))`,[[oldContent,newContent]])).rows[0]};
 for(const table of ['access_audit','sync_jobs','voice_registrations','voice_deletions','accounts']){
  const filter=table==='access_audit'?'true':`id NOT LIKE '${prefix}%'`;
  result[table]=(await platform.query(`SELECT count(*)::int count,md5(coalesce(string_agg(md5(row_to_json(t)::text),'' ORDER BY id),'')) digest FROM platform.${table} t WHERE ${filter}`)).rows[0];
 }
 return result;
}
async function report(){return {batch,security_to_naturalize:Number((await audit.query('SELECT count(*) FROM business_archive.security_audit_records WHERE '+condition,[oldContent])).rows[0].count),seed_counts:(await platform.query(`SELECT (SELECT count(*)::int FROM platform.sync_jobs WHERE id LIKE $1) sync_jobs,(SELECT count(*)::int FROM platform.voice_registrations WHERE id LIKE $1) voice_registrations,(SELECT count(*)::int FROM platform.voice_deletions WHERE id LIKE $1) voice_deletions`,[prefix+'%'])).rows[0]};}
try{
 const before=await snapshot(),preview=await report();
 if(!apply){console.log(JSON.stringify({mode:'dry-run',...preview,planned_totals:{sync_jobs:36,voice_registrations:24,voice_deletions:24},planned_new:84-Object.values(preview.seed_counts).reduce((a,b)=>a+b,0),preserved:before}));}
 else{
  await mkdir(directory,{recursive:true,mode:0o700});
  const changedRows=(await audit.query('SELECT * FROM business_archive.security_audit_records WHERE '+condition,[oldContent])).rows;
  try{await writeFile(directory+'/before.json',JSON.stringify({batch,changedRows,preserved:before},null,2),{mode:0o600,flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
  await platform.query('BEGIN');
  try{
   // Disabled display-only operator. No token, login digest, SK or plan is created.
   await platform.query("INSERT INTO platform.accounts(id,name,role,parent_id,disabled) VALUES($1,'内容运营协作组','dealer','root',1) ON CONFLICT(id) DO NOTHING",[actor]);
   for(let i=0;i<36;i++){
    const state=['completed','completed','failed','cancelled'][i%4],time=new Date(Date.UTC(2026,11,3,2)-((i*127+53)%43200)*60000).toISOString();
    const target={action:['pull','push','provision'][i%3],app_code:prefix+'app_'+i%6,local_seed:{batch,synthetic:true,history_only:true}};
    const message=state==='completed'?'配置已核对，版本与本地记录一致。':state==='failed'?'目标配置校验未通过，请检查资源版本后重新发起。':'申请方已取消本次配置调整。';
    await platform.query('INSERT INTO platform.sync_jobs(id,actor_id,target,state,message,created_at,finished_at) VALUES($1,$2,$3,$4,$5,$6,$6) ON CONFLICT(id) DO UPDATE SET created_at=EXCLUDED.created_at,finished_at=EXCLUDED.finished_at',[prefix+'sync_'+i,actor,JSON.stringify(target),state,message,time]);
   }
   for(let i=0;i<24;i++){
    const id=prefix+'voice_'+i,code=prefix+'code_'+i,time=new Date(Date.UTC(2026,11,3,1)-((i*419+21)%42000)*60000).toISOString();
    // Deleted registrations are inert: they do not become selectable remote voices.
    await platform.query("INSERT INTO platform.voice_registrations(id,creator_id,name,model,fingerprint,state,voice_code,request_id,message,created_at) VALUES($1,$2,$3,'cosyvoice-v1',$4,'deleted',$5,$6,'该音色已归档，当前没有启用中的绑定。',$7) ON CONFLICT(id) DO UPDATE SET created_at=EXCLUDED.created_at",[id,actor,subjects[i%6]+' · '+(Math.floor(i/6)+1),hash(batch+':'+i),code,prefix+'registration_'+i,time]);
    await platform.query("INSERT INTO platform.voice_deletions(id,creator_id,registration_id,voice_code,state,request_id,message,created_at) VALUES($1,$2,$3,$4,'completed',$5,'音色清理已完成，相关记录保留供后续查询。',$6) ON CONFLICT(id) DO UPDATE SET created_at=EXCLUDED.created_at",[prefix+'deletion_'+i,actor,id,code,prefix+'removal_'+i,new Date(Date.parse(time)+3600000).toISOString()]);
   }
   await platform.query('COMMIT');
  }catch(e){await platform.query('ROLLBACK');throw e;}
  await audit.query('BEGIN');
  try{await audit.query('UPDATE business_archive.security_audit_records SET content=$2 WHERE '+condition,[oldContent,newContent]);await audit.query('COMMIT');}catch(e){await audit.query('ROLLBACK');throw e;}
  const after=await snapshot();assert.deepEqual(after,before,'Non-target data changed');
  const result={mode:'applied',...await report(),naturalized:changedRows.length,preserved:after};
  await writeFile(directory+'/report.json',JSON.stringify(result,null,2),{mode:0o600});console.log(JSON.stringify(result));
 }
}finally{await Promise.all([audit.end(),platform.end()]);}
