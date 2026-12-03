// Explicit local development examples. No models, remote services, or historical-row rewrites.
// Usage: bun scripts/local/seed-audit-content-local.mjs --apply (otherwise read-only preview).
import {readFile,mkdir,writeFile,realpath} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {Database} from '../../xyuno-backend/services/xinyuzhou-api/src/data/database.ts';
import {generationProvenance} from '../../xyuno-backend/services/xinyuzhou-api/src/business/content-provenance/record.ts';
import {ContentVerifications} from '../../xyuno-backend/services/xinyuzhou-api/src/business/content-provenance/verifications.ts';
import {PgVerificationStore} from '../../xyuno-backend/services/xinyuzhou-api/src/data/content-provenance/verifications.ts';
import {createContentProvenance} from '../../xyuno-backend/services/xinyuzhou-api/src/runtime/content-provenance.ts';
const root=fileURLToPath(new URL('../../',import.meta.url));
const apply=process.argv.includes('--apply');
assert.ok(process.argv.slice(2).every(arg=>['--apply','--dry-run'].includes(arg)));
const host=(await readFile(root+'.runtime/dev-admin/socket-path','utf8')).trim();
assert.match(host,/^\/private\/tmp\/xyuno-admin-pg-[a-zA-Z0-9]+$/);
const batch='audit-content-20261203-v1',prefix='seed_audit_content_20261203_',tenant='local-content-examples-20261203';
const db=new Database({host,user:'postgres',database:'xyuno_client_admin_history_20261117'},'webapp2');
const audit=new Database({host,user:'postgres',database:'xyuno_security_audit_local'},'public');
const hash=v=>createHash('sha256').update(v).digest('hex');
const directory=root+'.runtime/audit-content-examples-20261203';
const topics=[
 ['周末城市漫步','请安排一条适合周末半天的城市漫步路线','沿着安静的河岸开始，先走到旧书店附近的街区，再找一家有窗边座位的咖啡馆。午后留出半小时整理照片，遇到下雨就把户外路段换成博物馆。'],
 ['雨夜书店的来信','写一段温暖而有悬念的故事开篇','雨点落在玻璃门上时，林夏正准备关灯。最后一位客人把一本没有书名的旧册放在柜台，说里面夹着一封迟到了十年的信。她翻开第一页，发现落款竟然是自己的名字。'],
 ['会员活动运营安排','整理会员活动的上线与客服协作清单','活动上线前先核对入口、权益说明与结束时间。运营确认领取路径，客服准备常见问题，开发检查失败反馈。领取成功只代表权益已入账，订单支付与退款仍以渠道回执为准。'],
 ['家庭阳台植物养护','为第一次养绿植的家庭写一份实用建议','先选择耐阴且容易观察状态的品种，把花盆放在通风的明亮处。浇水前检查表层土壤，避免每天固定加水。每周拍一张照片记录叶片变化，发现异常时先调整光照与通风。'],
 ['项目周报写作提纲','把本周进展整理为清晰的项目周报','先列出已经交付的结果，再说明正在推进的事项。每个风险写明影响、负责人和下一次确认时间。需要协作的部分给出明确输入，避免只写继续跟进而缺少可执行的下一步。'],
 ['新用户七日引导','设计一组节奏轻松的新用户引导','第一次进入只介绍一个最容易上手的入口。第三天提醒查看历史记录，第七天邀请用户整理偏好。主动关闭的提示不反复出现，每条消息保留一个清晰行动，让用户按自己的节奏探索。'],
 ['校园阅读讨论','规划一次二十分钟的阅读分享','先用三分钟回忆最有印象的场景，再请大家用原文支持自己的判断。没有读完的同学也可以选一小段参与。结束前每人写下一条新问题，把讨论的重点放在理解与表达。'],
 ['秋日海边旅行清单','准备一份两天一夜的海边旅行清单','随身带好轻便外套、雨具与常用物品，把证件和交通信息离线保存。第一天留出休息时间，第二天根据天气调整海边路线。餐饮和住宿提前确认营业时间，不把行程排得过满。'],
 ['设备配网帮助文案','给第一次连接设备的用户写操作说明','让设备保持通电并靠近路由器，确认手机已连接准备使用的网络。按页面提示进入配网状态后再提交信息。等待结果期间不要重复启动流程，失败时先查看明确原因再重试。'],
 ['友好感谢信','为协作伙伴写一封自然真诚的感谢信','谢谢你在这个阶段提供的支持。那些及时的建议和清晰的反馈，让我们更快找到问题，也让协作变得轻松。期待下一次继续一起推进新想法，祝你接下来的计划顺利展开。'],
 ['晨间学习计划','为工作日安排一份轻量学习计划','每天先用十分钟回顾昨天的问题，再选择一项具体练习。把难点写成可以回答的小问题，完成后记录方法。周末统一整理笔记，保留有效做法，适当调整下一周的节奏。'],
 ['山谷旅人的对话','续写一段山谷旅人与守林人的对话','守林人把地图转向灯光，说山口的风会在傍晚改变方向。旅人没有急着追问，只把水壶装满，记下桥边那棵白色树木。等雾散开时，两人终于看清远处亮着的一盏灯。'],
];
const names=['林予安','周知夏','许清禾','陈以宁','沈书言','江晚晴','陆星遥','苏景行','顾南枝','宋云舒','程若川','叶听澜'];
const models=['qwen3.7-plus','qwen-plus','deepseek-chat','qwen-turbo'];
let randomState=20261203;const random=()=>{randomState=(1664525*randomState+1013904223)>>>0;return randomState/4294967296;};
async function identity(database){const r=(await database.query("select current_setting('data_directory') directory,inet_server_addr() address,current_database() database")).rows[0];assert.equal(r.address,null);assert.equal(await realpath(r.directory),await realpath(root+'.runtime/dev-admin/pgdata'));return r.database;}
async function preserved(){
 const result={};
 for(const [table,condition,key]of [
  ['accounts',`tenant_id<>'${tenant}'`,'id'],['generation_jobs',`id NOT LIKE '${prefix}%'`,'id'],
  ['generation_steps',`job_id NOT LIKE '${prefix}%'`,"job_id||':'||name"],['content_provenance_supplements','true','id'],
  ['content_provenance_records',`request_id NOT LIKE '${prefix}%' AND NOT(tenant_id='provenance-simulation-local' AND (content LIKE '%模拟上游%' OR content LIKE '%本地溯源验收%')) AND request_id<>'aebfb64a-6be3-4237-ad8a-711611e997c0'`,'id']]){
  result[table]=(await db.query(`SELECT count(*)::int count,md5(coalesce(string_agg(md5(row_to_json(t)::text),'' ORDER BY ${key}),'')) digest FROM ${table} t WHERE ${condition}`)).rows[0];
 }
 return result;
}
try{
 assert.equal(await identity(db),'xyuno_client_admin_history_20261117');assert.equal(await identity(audit),'xyuno_security_audit_local');
 const before=await preserved();
 const placeholder=(await db.query("SELECT * FROM content_provenance_records WHERE tenant_id='provenance-simulation-local' AND request_id='aebfb64a-6be3-4237-ad8a-711611e997c0'")).rows;
 assert.ok(placeholder.length<=1);
 const config=placeholder[0]?{producer_name:placeholder[0].producer_name,content_producer:placeholder[0].metadata.ContentProducer,algorithm_name:placeholder[0].algorithm_name}:{producer_name:'南京芯伴智能科技有限公司',content_producer:'南京芯伴智能科技有限公司',algorithm_name:'芯宇宙智能内容生成算法'};
 if(!apply){console.log(JSON.stringify({mode:'dry-run',databases:[db.pool.options.database,audit.pool.options.database],batch,new_records:72,new_accounts:12,new_conversations:12,new_verifications:24,placeholder_records:placeholder.length,preserved:before}));}
 else{
  await mkdir(directory,{recursive:true,mode:0o700});
  // Preserve the single known rehearsal record and its derived output before a first rewrite.
  const outputs=placeholder[0]?(await db.query('SELECT * FROM content_output_assets WHERE record_id=$1',[placeholder[0].id])).rows:[];
  try{await writeFile(directory+'/before.json',JSON.stringify({batch,placeholder,outputs,preserved:before},null,2),{mode:0o600,flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
  await db.transaction(async c=>{
   if(placeholder[0]&&(placeholder[0].content.includes('模拟上游')||placeholder[0].content.includes('本地溯源验收'))){
    const content=topics[0][0]+'\n'+topics[0][2],digest=hash(content),metadata={...placeholder[0].metadata,ReservedCode1:digest};
    await c.query('UPDATE content_provenance_records SET content=$2,content_hash=$3,metadata=$4 WHERE id=$1',[placeholder[0].id,content,digest,JSON.stringify(metadata)]);
    await c.query(`UPDATE content_output_assets SET content_hash=$2,content_bytes=content_output_payload($3,$4::jsonb),artifact_hash=encode(sha256(content_output_payload($3,$4::jsonb)),'hex') WHERE record_id=$1`,[placeholder[0].id,digest,content,JSON.stringify(metadata)]);
   }
   for(let i=0;i<12;i++){
    const account=prefix+'account_'+i,conversation=prefix+'conversation_'+i;
    await c.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id,display,preferences,profile_settings) VALUES($1,$2,$3,$4,'{}','{}') ON CONFLICT(id) DO NOTHING`,[account,tenant,prefix+'user_'+i,JSON.stringify({name:names[i],local_seed:{batch,synthetic:true}})]);
    await c.query(`INSERT INTO conversations(id,account_id,title,kind,work_snapshot,model,client_ref) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,[conversation,account,topics[i][0],i%3===1?'story':'character',JSON.stringify({name:topics[i][0],local_seed:{batch,synthetic:true}}),models[i%4],batch]);
   }
   for(let i=0;i<72;i++){
    const topic=topics[i%12],account=prefix+'account_'+i%12,conversation=prefix+'conversation_'+i%12,job=prefix+'job_'+i,request=prefix+'request_'+i;
    const created=new Date(Date.UTC(2026,11,3,7)-Math.floor(random()*29*86400000)).toISOString(),model=models[Math.floor(random()*models.length)];
    const content=`${topic[0]}｜${['简明版','行动指南','讨论提纲','温暖叙述','细节补充','周末专栏'][Math.floor(i/12)]}\n${topic[2]}\n${['建议先从最容易完成的一步开始，再根据反馈调整。','可以把关键事项写在清单上，完成后及时记录。','如果时间有限，优先保留最重要的目标和必要步骤。'][Math.floor(random()*3)]}`;
    const provenance=generationProvenance(content,job,'answer',model,config),seed={batch,synthetic:true,source:'local_development_examples'};
    await c.query(`INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status,result,created_at,updated_at,not_before) VALUES($1,$2,$3,$4,'conversation_turn',$5,$6,'completed',$7,$8,$8,$8) ON CONFLICT(id) DO NOTHING`,[job,account,conversation,request,hash(request),JSON.stringify({text:topic[1],instruction:topic[1],local_seed:seed}),JSON.stringify({text:content,user_message:{text:topic[1]},local_seed:seed}),created]);
    await c.query(`INSERT INTO generation_steps(job_id,name,request_id,request,result,metadata) VALUES($1,'answer',$2,$3,$4,$5) ON CONFLICT(job_id,name) DO NOTHING`,[job,request,JSON.stringify({model,prompt:topic[1]}),JSON.stringify({text:content}),JSON.stringify({local_seed:seed})]);
    await c.query(`INSERT INTO content_provenance_records(id,tenant_id,account_id,job_id,step_name,conversation_id,request_id,created_at,content_type,content,content_hash,metadata,producer_name,algorithm_name,model,configuration_status) VALUES($1,$2,$3,$4,'answer',$5,$6,$7,'text',$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(job_id,step_name) DO NOTHING`,[provenance.id,tenant,account,job,conversation,request,created,content,provenance.content_hash,JSON.stringify(provenance.metadata),provenance.producer_name,provenance.algorithm_name,model,provenance.configuration_status]);
   }
  });
  const reader=createContentProvenance(db),service=new ContentVerifications(new PgVerificationStore(audit),async(actor,input)=>({...await reader.inspect(actor,input),provenance:{kind:'local_example',batch,synthetic:true,source:'actual_local_codec_execution'}}));
  const records=(await db.query('SELECT r.id,r.content,o.content_bytes FROM content_provenance_records r JOIN content_output_assets o ON o.record_id=r.id WHERE r.tenant_id=$1 ORDER BY r.request_id LIMIT 6',[tenant])).rows;
  const states={};
  for(let i=0;i<24;i++){
   const row=records[Math.floor(i/4)],type=i%4;let bytes=Buffer.from(row.content_bytes),mime='application/json';
   if(type===1){bytes=Buffer.from(row.content);mime='text/plain';}
   if(type===2){const obj=JSON.parse(bytes.toString());obj.content+='补充说明';bytes=Buffer.from(JSON.stringify(obj));}
   if(type===3){const obj=JSON.parse(bytes.toString());obj.AIGC.ProduceID=prefix+'unregistered_'+i;bytes=Buffer.from(JSON.stringify(obj));}
   const file_name=topics[Math.floor(i/4)][0]+['.aigc.json','.txt','_修订稿.json','_归档稿.json'][type];
   const result=await service.inspect({id:prefix+'reviewer',role:'admin',tenant_id:tenant},{request_id:prefix+'verification_'+i,file_name,mime_type:mime,content_base64:bytes.toString('base64')});
   states[result.status]=(states[result.status]||0)+1;
  }
  const after=await preserved();assert.deepEqual(after,before,'Non-seed source data changed');
  const counts=(await db.query('SELECT count(*)::int records,count(distinct account_id)::int accounts,count(distinct conversation_id)::int conversations,count(distinct model)::int models FROM content_provenance_records WHERE tenant_id=$1',[tenant])).rows[0];
  const report={batch,tenant,...counts,verifications:states,preserved:after,placeholder_remaining:Number((await db.query("SELECT count(*) FROM content_provenance_records WHERE content LIKE '%模拟上游%' OR content LIKE '%本地溯源验收%'")).rows[0].count)};
  await writeFile(directory+'/report.json',JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report));
 }
}finally{await Promise.all([db.close(),audit.close()]);}
