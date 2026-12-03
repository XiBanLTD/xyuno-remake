// Explicitly authorized historical registration on the verified local snapshot.
// Default is dry-run. No gateway/model calls; no writes to original business rows.
import {readFile,mkdir,appendFile,realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {Database} from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.ts';
import {migrateComponent} from '../../xyuno-backend/services/xinyuzhou-api/src/data/migrations/runner.ts';
import {historicalSupplementSnapshot,supplementHistoricalContent} from '../../xyuno-backend/services/xinyuzhou-api/src/data/content-provenance/supplements.ts';

const root=fileURLToPath(new URL('../../',import.meta.url));
const apply=process.argv.slice(2).includes('--apply');
assert.ok(process.argv.slice(2).every(arg=>['--apply','--dry-run'].includes(arg)),'Use --dry-run or --apply');
const socket=(await readFile(root+'.runtime/dev-admin/socket-path','utf8')).trim();
assert.match(socket,/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
const database='xyuno_client_admin_history_20261117',schema='webapp2';
const db=new Database({host:socket,user:'postgres',database},schema);
const directory=root+'.runtime/business-admin-local';
const declaration={
 producer_name:'南京芯伴智能科技有限公司',content_producer:'南京芯伴智能科技有限公司',algorithm_name:'芯宇宙智能内容生成算法',
 actor:'maintenance-script:user-authorized',source:'阿里云历史快照（2026-11-17） · 用户授权历史补录',
 basis:'Label依据已保存的历史模型最终输出；生成主体与算法名称依据当前用户确认声明，非历史文件原始元数据或备案证明；ProduceID为本次新登记补录编号，ReservedCode1为历史原文UTF-8字节SHA-256。',
};
async function log(report){
 await mkdir(directory,{recursive:true,mode:0o700});
 await appendFile(directory+'/provenance-supplement-runs.jsonl',JSON.stringify({logged_at:new Date().toISOString(),...report})+'\n',{mode:0o600});
 console.log(JSON.stringify(report));
}
try{
 const identity=(await db.query("SELECT current_setting('data_directory') directory,inet_server_addr() address,current_database() database,current_schema() schema")).rows[0];
 assert.equal(identity.address,null);assert.equal(identity.database,database);assert.equal(identity.schema,schema);
 assert.equal(await realpath(identity.directory),await realpath(root+'.runtime/dev-admin/pgdata'));
 const before=await db.transaction(historicalSupplementSnapshot,{readOnlySnapshot:true});
 assert.equal(before.candidates,7009,'Source count changed: review authorized snapshot before supplementing');
 assert.equal(before.missing_model,0,'Historical model evidence is required');
 const counts=(await db.query('SELECT (SELECT count(*) FROM generation_jobs) jobs,(SELECT count(*) FROM generation_steps) steps,(SELECT count(*) FROM content_provenance_records) formal_records')).rows[0];
 const hasTable=!!(await db.query("SELECT to_regclass('webapp2.content_provenance_supplements') name")).rows[0].name;
 const existing=hasTable?Number((await db.query('SELECT count(*) FROM content_provenance_supplements')).rows[0].count):0;
 await log({mode:'dry-run',database,schema,socket,source_tables:['generation_jobs','generation_steps','accounts'],target_table:'webapp2.content_provenance_supplements',hash_basis:'SHA-256 of exact saved final-answer UTF-8 bytes',...before,existing_supplements:existing,original_counts:counts});
 if(apply){
  const result=await db.transaction(async client=>{
   await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
   const migrations=await migrateComponent(client,'core',schema);
   const locked=await historicalSupplementSnapshot(client);assert.deepEqual(locked,before,'Source changed before registration');
   const registered=await supplementHistoricalContent(client,declaration);
   const after=await historicalSupplementSnapshot(client);assert.deepEqual(after,before,'Original history changed');
   const afterCounts=(await client.query('SELECT (SELECT count(*) FROM generation_jobs) jobs,(SELECT count(*) FROM generation_steps) steps,(SELECT count(*) FROM content_provenance_records) formal_records')).rows[0];
   assert.deepEqual(afterCounts,counts,'Original record counts changed');
   return {...registered,source_anchor:after.source_anchor,original_counts:afterCounts,migrations:migrations.filter(m=>m.version>=10),original_history_unchanged:true};
  });
  await log({mode:'applied',database,schema,actor:declaration.actor,...result});
 }
}finally{await db.close();}
