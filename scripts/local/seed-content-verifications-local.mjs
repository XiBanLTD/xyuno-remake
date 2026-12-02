// Explicit local rehearsal only. Run with bun; original databases are read-only.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {Database} from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.ts';
import {ContentVerifications} from '../../xyuno-backend/services/xinyuzhou-api/src/business/content-provenance/verifications.ts';
import {PgVerificationStore} from '../../xyuno-backend/services/xinyuzhou-api/src/data/content-provenance/verifications.ts';
import {createContentProvenance} from '../../xyuno-backend/services/xinyuzhou-api/src/runtime/content-provenance.ts';
import {embedContentProvenance} from '../../xyuno-backend/services/xinyuzhou-api/src/infrastructure/content-provenance.ts';
const root=fileURLToPath(new URL('../../',import.meta.url));
const socket=(await readFile(root+'.runtime/dev-admin/socket-path','utf8')).trim();
assert.match(socket,/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
const config=database=>({host:socket,user:'postgres',database});
const target=new Database(config('xyuno_security_audit_local'),'public');
const original=new Database({...config('xyuno_business_admin_local'),options:'-c default_transaction_read_only=on'},'public');
const source=new Database({...config('xyuno_client_admin_history_20261117'),options:'-c default_transaction_read_only=on'});
const batch='provenance-20261202-v1',hash=value=>createHash('sha256').update(value).digest('hex');
const actor={id:'local-rehearsal-verifier',role:'superadmin',tenant_id:null};
const directory=root+'.runtime/business-admin-local/content-verification-inputs';
try {
 assert.equal((await target.query('SHOW data_directory')).rows[0].data_directory,root+'.runtime/dev-admin/pgdata');
 const historical=(await original.query('SELECT * FROM business_archive.content_verifications ORDER BY id')).rows;
 const before=hash(JSON.stringify(historical));
 if(!(await target.query("SELECT to_regclass('business_archive.content_verifications') AS name")).rows[0].name)
  await target.query(await readFile(root+'xyuno-backend/services/xinyuzhou-api/backend/migrations/business/0020-content-verifications.sql','utf8'));
 // Preserve existing conclusions; provenance identifies copied history separately.
 for(const row of historical)await target.query(`INSERT INTO business_archive.content_verifications SELECT * FROM jsonb_populate_record(NULL::business_archive.content_verifications,$1::jsonb) ON CONFLICT(actor_id,request_id) DO NOTHING`,[JSON.stringify({...row,result:{...row.result,provenance:{kind:'historical_snapshot',source:'xyuno_business_admin_local.business_archive.content_verifications',original_id:row.id,batch}}})]);
 const provenance=createContentProvenance(source);
 const service=new ContentVerifications(new PgVerificationStore(target),async(a,input)=>({...await provenance.inspect(a,input),provenance:{kind:'synthetic',source:'local_codec_execution',batch,virtual_identity:true,description:'脱敏原创演练输入经实际解析及当前历史库只读匹配；无数字签名或供应商认证。'}}));
 await mkdir(directory,{recursive:true,mode:0o700});
 const manifest=[];
 const topics=['周末阅读计划','项目进度汇报','角色故事开篇','旅行清单整理','学习时间安排','朋友感谢信','科普问答','城市生活随笔'];
 for(let i=0;i<144;i++){
  const type=i%3,scenario=Math.floor(i/3),name=topics[scenario%topics.length];
  const text=`演练素材 ${scenario+1}：${name}。先明确目标，再列出三个可执行步骤；完成后记录感受并调整下一次安排。本素材为脱敏原创模拟，不代表真实用户输入。`;
  let bytes,mime_type,file_name,expected;
  if(type===0){bytes=Buffer.from(text);mime_type='text/plain';file_name=`演练-${name}-${scenario+1}.txt`;expected='missing_metadata';}
  else {
   const metadata={Label:'1',ContentProducer:'LOCAL-REHEARSAL-NOT-A-REGISTERED-PRODUCER',ProduceID:`local_rehearsal_${scenario+1}`,ReservedCode1:hash(text),ContentPropagator:'',PropagateID:'',ReservedCode2:''};
   const encoded=embedContentProvenance(Buffer.from(text),'text/plain',metadata).payload;
   bytes=type===1?encoded:Buffer.from(encoded.toString().replace(text,text+'（模拟传输后内容变化）'));
   mime_type='application/json';file_name=`演练-${name}-${scenario+1}-${type===1?'自声明未留存':'内容损坏'}.json`;expected=type===1?'unmatched':'invalid_file';
  }
  const request_id=`local_provenance_${batch}_${i}`;
  const result=await service.inspect(actor,{request_id,file_name,mime_type,content_base64:bytes.toString('base64')});
  assert.equal(result.status,expected);assert.notEqual(result.artifact_hash_matches,true);assert.notEqual(result.historical_content_match,true);
  // Spread over a month for date filtering; request IDs make repeated runs idempotent.
  const created=new Date(Date.now()-(47-scenario)*12*3600000-(i%3)*900000).toISOString();
  await target.query("UPDATE business_archive.content_verifications SET created_at=$2,updated_at=$2,result=jsonb_set(result,'{provenance}',$3::jsonb) WHERE id=$1",[result.id,created,JSON.stringify({kind:'synthetic',source:'local_codec_execution',batch,virtual_identity:true,description:'脱敏原创演练输入经实际解析及当前历史库只读匹配；无数字签名或供应商认证。'})]);
  await writeFile(directory+'/'+file_name,bytes,{mode:0o600});
  manifest.push({id:result.id,request_id,file_name,mime_type,status:result.status,file_hash:hash(bytes),batch});
 }
 const after=hash(JSON.stringify((await original.query('SELECT * FROM business_archive.content_verifications ORDER BY id')).rows));
 assert.equal(after,before,'Original verification rows changed');
 const counts=(await target.query('SELECT status,count(*)::int count FROM business_archive.content_verifications GROUP BY status ORDER BY status')).rows;
 await writeFile(directory+'/manifest.json',JSON.stringify({batch,description:'实际codec核验；不含签名或成功认证声明',historical:historical.length,synthetic:manifest.length,inputs:manifest},null,2)+'\n',{mode:0o600});
 console.log(JSON.stringify({database:'xyuno_security_audit_local',historical:historical.length,synthetic:manifest.length,counts,original_unchanged:true,inputs:directory}));
}finally{await Promise.all([target.pool.end(),original.pool.end(),source.pool.end()]);}
