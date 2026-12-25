// Characterization of the content-provenance ledger list (`ContentProvenance.list` over `PgProvenanceStore.list`): which rows each role sees, every filter
// alone and combined, page boundaries, `total`, the response field set and its key order, in the plain, historical-source and local-example modes.
// Expected responses live in tests/fixtures/content-provenance-list.golden.json and are compared byte for byte. They were captured from the implementation
// that counted and paged with two separate full projections; they must stay identical when counting and paging share one projection and the filter set
// is computed from a narrow projection (docs/PG9_AUDIT_AGGREGATION_DESIGN_20261226.md section 4).
// The data deliberately covers every join of the projection: output assets keyed by (record, tenant, account) with a stale hash and a foreign-owner twin,
// filing settings keyed by (tenant, model), asset registrations, generation jobs owned by another account or tenant, the image `LATERAL` summary with its
// priority and blank-skipping, the title and input-summary regular expressions, historical answers with recorded and changed supplements, and local examples
// that repeat an id (a repeated example joins twice, so the row appears twice; that must stay).
// Regenerate only after a deliberate behaviour change: UPDATE_PROVENANCE_LIST_GOLDEN=1 node --import tsx --test tests/split/content-provenance-list.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateComponent} from '../../src/data/migrations/runner.js';
import {PgProvenanceStore,type LocalImageExample,type LocalBusinessFields} from '../../src/data/content-provenance/repository.js';
import {ContentProvenance} from '../../src/business/content-provenance/service.js';
import type {ProvenanceActor} from '../../src/business/ports/content-provenance.js';

const goldenUrl=new URL('../fixtures/content-provenance-list.golden.json',import.meta.url);
type Query=Record<string,string>;
type Row={id:string;tenant:string;account:string;job:string;step?:string;at:string;type?:string;content:string;model?:string;status?:string;produce?:boolean;stale?:boolean};
const meta=(id:string)=>({Label:'1',ContentProducer:'测试主体',ProduceID:'pid-'+id,ReservedCode1:'',ContentPropagator:'',PropagateID:'',ReservedCode2:''});
const rows:Row[]=[
 // text with an HTML comment, tags, CRLF and a first line that becomes the display name
 {id:'rec-01',tenant:'t-a',account:'ua1',job:'job-01',at:'2026-12-01T12:00:00Z',content:'<!--说明-->\r\n<answer>\r\n  <title>首行一</title>\r\n第二行\r\n</answer>',model:'m-x'},
 // two rows with the same created_at: order falls back to id
 {id:'rec-03',tenant:'t-a',account:'ua2',job:'job-03',at:'2026-12-02T09:00:00Z',content:'Needle 内容 three',model:'m-y'},
 {id:'rec-02',tenant:'t-a',account:'ua1',job:'job-02',at:'2026-12-02T09:00:00Z',content:'  \n  前导空白后的名称 Alpha 很长的首行很长的首行很长的首行很长的首行很长的首行很长的首行很长的首行很长的首行很长的首行',model:'m-x'},
 // not text: no output asset is registered
 {id:'rec-04',tenant:'t-a',account:'ua2',job:'job-04',at:'2026-12-03T10:00:00Z',type:'audio',content:'音频说明',model:''},
 {id:'rec-05',tenant:'t-b',account:'ub1',job:'job-05',at:'2026-12-03T11:00:00Z',content:'Beta needle 内容',model:'m-x'},
 {id:'rec-06',tenant:'t-b',account:'ub1',job:'job-06',at:'2026-12-04T10:00:00Z',content:'无主体配置的内容',model:'m-z',status:'missing_producer_configuration'},
 // the stored asset hash no longer matches the record: not linked
 {id:'rec-07',tenant:'t-c',account:'uc1',job:'job-07',at:'2026-12-04T11:00:00Z',content:'Gamma 内容',model:'m-x',stale:true},
 // account ua1 belongs to t-a but the record says t-b: the job and the account do not belong to the record's tenant
 {id:'rec-08',tenant:'t-b',account:'ua1',job:'job-08',at:'2026-12-05T10:00:00Z',content:'跨租户记录',model:'m-x'},
 {id:'rec-09',tenant:'t-a',account:'ua1',job:'job-09',at:'2026-12-05T11:00:00Z',type:'video',content:'v',model:'m-x'},
 // shadows a completed historical job, which must then disappear from the historical source
 {id:'rec-10',tenant:'t-a',account:'ua1',job:'job-hist-dup',step:'answer',at:'2026-12-06T10:00:00Z',content:'被留存覆盖的历史',model:'m-x'},
 {id:'rec-11',tenant:'t-a',account:'ua1',job:'job-11',at:'2026-12-06T11:00:00Z',content:'Percent 100% and under_score',model:'m-y'},
 {id:'rec-12',tenant:'t-a',account:'ua2',job:'job-12',step:'completion',at:'2026-12-07T10:00:00Z',content:'   <br/>  ',model:'m-y'},
 {id:'rec-13',tenant:'t-a',account:'ua2',job:'job-13',at:'2026-11-29T12:00:00Z',content:'最早的记录 earliest',model:'m-x'},
];
const examples:(LocalImageExample|LocalBusinessFields)[]=[];
async function seed(db:Database){
 const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
 for(const [id,tenant,upstream,name] of [['ua1','t-a','ext-a1','甲用户'],['ua2','t-a','ext-a2','乙用户'],['ub1','t-b','ext-b1','丙用户'],['uc1','t-c','ext-c1','丁用户']])
  await q("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES($1,$2,$3,$4)",[id,tenant,upstream,JSON.stringify({name})]);
 await q("INSERT INTO account_contact_phones(account_id,phone) VALUES('ua1','13800000001'),('ub1','13900000002')");
 // generation jobs: the input summary reads result.user_message.text, then input.text, then input.instruction
 const job=(id:string,account:string,input:object,result:object|null,at:string)=>q("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,result,status,created_at) VALUES($1,$2,$1,'turn',$1,$3,$4,'completed',$5)",[id,account,JSON.stringify(input),result?JSON.stringify(result):null,at]);
 await job('job-01','ua1',{text:'用户输入  多个空格\n换行'},null,'2026-12-01T11:00:00Z');
 await job('job-02','ua1',{text:'回退文本'},{user_message:{text:'优先 的 结果文本'}},'2026-12-02T08:00:00Z');
 await job('job-03','ua2',{instruction:'指令内容 Needle'},null,'2026-12-02T08:30:00Z');
 await job('job-04','ua1',{text:'账号不一致的输入'},null,'2026-12-03T09:00:00Z');
 await job('job-05','ub1',{text:'beta 输入',local_seed:{synthetic:true,source:'local_development_examples',batch:'b1'}},null,'2026-12-03T10:00:00Z');
 await job('job-08','ua1',{text:'租户不一致的输入'},null,'2026-12-05T09:00:00Z');
 await job('job-11','ua1',{text:'x'.repeat(200)},null,'2026-12-06T09:00:00Z');
 for(const r of rows)await q(`INSERT INTO content_provenance_records(id,tenant_id,account_id,job_id,step_name,conversation_id,request_id,created_at,content_type,content,content_hash,metadata,producer_name,algorithm_name,model,configuration_status)
  VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,encode(sha256(convert_to($9,'UTF8')),'hex'),$10,'主体','算法',$11,$12)`,
  [r.id,r.tenant,r.account,r.job,r.step??'answer','req-'+r.id,r.at,r.type??'text',r.content,JSON.stringify(r.status?{}:meta(r.id)),r.model??'',r.status??'configured']);
 await q("UPDATE content_provenance_records SET content_hash='stale-hash' WHERE id='rec-07'");
 // a twin asset of rec-03 owned by another tenant and account; the join must pick only the owner's
 await q("SELECT register_content_output('rec-03','t-b','ub1','job-03','answer','Needle 内容 three','2026-12-02T09:00:00Z')");
 await q("UPDATE content_output_assets SET registered_at='2026-12-10T00:00:00Z'");
 for(const [tenant,model,status] of [['t-a','m-x','algorithm_filed'],['t-a','m-y','filing_pending'],['t-b','m-x','filing_failed'],['t-b','m-z','algorithm_filed'],['t-c','m-q','filing_pending'],['t-a','hist-model','algorithm_filed']])
  await q("INSERT INTO content_provenance_filing_settings(tenant_id,model,status,revision,updated_by,updated_at) VALUES($1,$2,$3,1,'op','2026-12-09T00:00:00Z')",[tenant,model,status]);
 // images
 for(const [id,account,status,at] of [['img-01','ua1','ready','2026-12-03T12:00:00Z'],['img-02','ua1','ready','2026-12-04T12:00:00Z'],['img-03','ua2','ready','2026-12-04T12:00:00Z'],['img-04','ub1','ready','2026-12-05T12:00:00Z'],['img-05','ua1','pending','2026-12-05T12:00:00Z'],['img-06','uc1','deleting','2026-12-05T12:00:00Z'],['img-07','ua1','ready','2026-12-06T12:00:00Z'],['img-08','ua2','ready','2026-12-06T12:00:00Z']])
  await q("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes,updated_at) VALUES($1,$2,$3,$4,640,480,2048,$5)",[id,account,'k/'+id,status,at]);
 await q("UPDATE content_asset_registrations SET registered_at='2026-12-10T01:00:00Z'");
 await q("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('work-1','ua1','story','关联作品名',$1),('work-blank','ua1','story','','{}'),('work-foreign','ub1','story','别人的作品','{}')",[JSON.stringify({description:'作品描述',summary:'作品摘要'})]);
 await q("INSERT INTO conversations(id,account_id,title,kind,work_snapshot) VALUES('conv-1','ua2','会话标题','story','{}'),('conv-2','ua1','次选会话','story','{}'),('conv-3','ua1','同资产的会话','story','{}')");
 await q("INSERT INTO personas(id,account_id,name) VALUES('persona-1','ua1','角色甲')");
 await q(`INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES
  ('img-01','ua1','work','work-1'),('img-01','ua1','conversation','conv-3'),('img-02','ua1','persona','persona-1'),('img-03','ua2','conversation','conv-1'),
  ('img-07','ua1','work','work-blank'),('img-07','ua1','conversation','conv-2'),('img-08','ua2','work','work-foreign')`);
 // historical answers (only visible when the historical source is configured)
 const hjob=(id:string,account:string,status:string,at:string)=>q("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,created_at) VALUES($1,$2,$1,'turn',$1,$3,$4,$5)",[id,account,JSON.stringify({text:'历史输入 '+id}),status,at]);
 const step=(job:string,name:string,text:string|null,model?:string)=>q("INSERT INTO generation_steps(job_id,name,request_id,request,result) VALUES($1,$2,$1,$3,$4)",[job,name,JSON.stringify(model?{model}:{}),JSON.stringify(text===null?{}:{text})]);
 await hjob('h-done1','ua1','completed','2026-12-06T12:00:00Z');await step('h-done1','answer','History needle answer 一','hist-model');await step('h-done1','inner-os','内部');
 await hjob('h-done2','ua2','completed','2026-12-07T12:00:00Z');await step('h-done2','answer','History 第二条');
 await hjob('h-failed','ua1','failed','2026-12-07T12:00:00Z');await step('h-failed','answer','失败任务的回答');
 await hjob('h-inner','ua1','completed','2026-12-07T12:00:00Z');await step('h-inner','inner-os','只有内部步骤');
 await hjob('h-empty','ua1','completed','2026-12-07T12:00:00Z');await step('h-empty','answer','');
 await hjob('h-other','ub1','completed','2026-12-05T12:00:00Z');await step('h-other','answer','Other tenant history','hist-model');
 await hjob('job-hist-dup','ua1','completed','2026-12-06T10:00:00Z');await step('job-hist-dup','answer','被留存覆盖的历史');
 const sha=async(text:string)=>(await q("SELECT encode(sha256(convert_to($1,'UTF8')),'hex') h",[text])).rows[0].h as string;
 const supplement=async(id:string,job:string,account:string,tenant:string,hash:string)=>q(`INSERT INTO content_provenance_supplements(id,history_id,tenant_id,account_id,job_id,step_name,original_content_hash,original_task_created_at,metadata,producer_name,algorithm_name,model,supplemented_at,supplemented_by,source,basis)
  VALUES($1,$1||'-history',$2,$3,$4,'answer',$5,'2026-12-06T12:00:00Z',$6,'补录主体','补录算法','hist-model','2026-12-08T00:00:00Z','op','补录来源','补录依据')`,[id,tenant,account,job,hash,JSON.stringify({...meta(id),ProduceID:id})]);
 await supplement('sup-1','h-done1','ua1','t-a',await sha('History needle answer 一'));
 await supplement('sup-2','h-done2','ua2','t-a','0'.repeat(64));
}
// Local examples need the historical ids, which are hashes computed by the projection.
async function localExamples(history:PgProvenanceStore){
 const root={superadmin:true},listed=(await history.list(root,{page_size:'100'})).items;
 const historyId=listed.find(r=>r.job_id==='h-done1')!.id;
 const business=(id:string,tenant:string,account:string,extra:object={}):LocalBusinessFields=>({kind:'business_fields',id,tenant_id:tenant,account_id:account,...extra});
 const full=(id:string,tenant:string,account:string,job:string,at:string):LocalImageExample=>({id,tenant_id:tenant,account_id:account,job_id:job,step_name:'ex-step',conversation_id:'ex-conv',request_id:'ex-req-'+job,created_at:at,producer_name:'示例主体',algorithm_name:'示例算法',model:'ex-model',input_summary:'示例输入 '+id,asset_display_url:'/ex/'+id+'.webp',preview_display_url:'/ex/'+id+'-preview.webp',metadata:{Label:'1',ContentProducer:'示例主体',ProduceID:'ex-'+id,ReservedCode1:'',ContentPropagator:'',PropagateID:'',ReservedCode2:''}});
 return [
  full('img-01','t-a','ua1','ex-job-1','2026-12-07T12:00:00Z'),
  // repeated id with the same outer fields but another job and created_at: the image appears twice, each pairing with both examples
  {...full('img-01','t-a','ua1','ex-job-1b','2026-12-08T12:00:00Z'),input_summary:'示例输入 img-01',asset_display_url:'/ex/img-01.webp'},
  business('rec-01','t-a','ua1',{input_summary:'业务字段输入',asset_display_url:'/biz/rec-01.png',preview_display_url:'/biz/rec-01-preview.png'}),
  business('rec-01','t-a','ua1',{input_summary:'业务字段输入',asset_display_url:'/biz/rec-01.png',preview_display_url:'/biz/rec-01-preview.png'}),
  business('img-02','t-a','ua1',{input_summary:'图片业务字段输入'}),
  full('img-03','t-a','ua2','ex-job-3','2026-11-28T12:00:00Z'),
  // another tenant than the record: never joins
  business('rec-05','t-c','ub1',{input_summary:'租户不符的输入'}),
  business(historyId,'t-a','ua1',{input_summary:'历史记录的业务字段输入'}),
 ];
}

const root:ProvenanceActor={id:'root',role:'superadmin'};
const actors:Record<string,ProvenanceActor>={root,adminA:{id:'adm-a',role:'admin',tenant_id:'t-a'},dealerB:{id:'dl-b',role:'dealer',tenant_id:'t-b'},reviewerA:{id:'rv-a',role:'reviewer',tenant_id:'t-a'},adminNone:{id:'adm-x',role:'admin',tenant_id:'t-none'},
 adminNoTenant:{id:'adm-n',role:'admin',tenant_id:null},viewer:{id:'vw',role:'user',tenant_id:'t-a'}};
const config={producer_name:'测试主体',content_producer:'TEST',algorithm_name:'测试模型'};
const codec={embed:(content:Buffer)=>content,read:()=>({metadata:null,contentHash:null})};
const sign=async(key:string)=>key==='k/img-04'?null:'https://signed.test/'+key;

// Filters one at a time, then combined. Values are chosen so that each filter matches some rows of several kinds and misses others.
const single:[string,Query][]=[
 ['全部，默认分页',{}],['全部，一页放下',{page_size:'100'}],['第 2 页，每页 5 条',{page:'2',page_size:'5'}],['最后一页，每页 5 条',{page:'5',page_size:'5'}],['超出末页',{page:'99',page_size:'5'}],['每页 1 条第 3 页',{page:'3',page_size:'1'}],
 ['q 命中编号',{q:'rec-0'}],['q 命中账号，忽略大小写',{q:'UA1'}],['q 字面百分号',{q:'%'}],['q 字面下划线',{q:'_'}],['q 无匹配',{q:'zzz'}],
 ['user_id 精确',{user_id:'ua2'}],['user_id 不是子串匹配',{user_id:'ua'}],
 ['user_query 昵称',{user_query:'乙用户'}],['user_query 手机号',{user_query:'1380000'}],['user_query 上游编号',{user_query:'EXT-B1'}],['user_query 账号',{user_query:'ua1'}],['user_query 字面百分号',{user_query:'%'}],
 ['content_id 子串',{content_id:'REC-1'}],['content_id 字面百分号',{content_id:'%'}],
 ['produce_id 文本记录',{produce_id:'pid-rec-03'}],['produce_id 文本记录子串',{produce_id:'PID-'}],['produce_id 回退为记录编号',{produce_id:'rec-04'}],['produce_id 图片登记编号子串',{produce_id:'8504381-FBD3'}],['produce_id 历史记录编号不算',{produce_id:'history_'}],
 ['content_type text',{content_type:'text'}],['content_type image',{content_type:'image'}],['content_type audio',{content_type:'audio'}],['content_type video',{content_type:'video'}],
 ['content_name 文本首行',{content_name:'首行一'}],['content_name 图片关联作品首行',{content_name:'关联作品名'}],['content_name 图片关联作品第二行不算',{content_name:'作品描述'}],['content_name 图片关联会话',{content_name:'会话'}],['content_name 长首行前缀',{content_name:'很长的首行'.repeat(9)}],['content_name 长首行超过 60 字的部分被截断',{content_name:'很长的首行'.repeat(13)}],['content_name 字面下划线',{content_name:'_'}],['content_name 第二行不算',{content_name:'第二行'}],
 ['task_id 子串',{task_id:'JOB-0'}],['task_id 字面百分号',{task_id:'%'}],['task_id 历史任务',{task_id:'h-done'}],
 ['input_summary 结果文本优先',{input_summary:'优先 的'}],['input_summary 空白折叠',{input_summary:'多个空格 换行'}],['input_summary 指令',{input_summary:'needle'}],['input_summary 账号不一致不泄漏',{input_summary:'账号不一致'}],['input_summary 租户不一致不泄漏',{input_summary:'租户不一致'}],['input_summary 截断到 160 字后整串匹配',{input_summary:'x'.repeat(160)}],['input_summary 历史任务输入',{input_summary:'历史输入'}],['input_summary 示例输入',{input_summary:'示例输入'}],['input_summary 业务字段输入',{input_summary:'业务字段'}],
 ['attachment_status linked',{attachment_status:'linked'}],['attachment_status unlinked',{attachment_status:'unlinked'}],['attachment_id 图片编号',{attachment_id:'img-0'}],['attachment_id uuid 前缀',{attachment_id:'-'}],['attachment_id 无匹配',{attachment_id:'zzzz'}],
 ['filing_status not_recorded',{filing_status:'not_recorded'}],['filing_status algorithm_filed',{filing_status:'algorithm_filed'}],['filing_status filing_pending',{filing_status:'filing_pending'}],['filing_status filing_failed',{filing_status:'filing_failed'}],
 ['start_date',{start_date:'2026-12-04'}],['end_date',{end_date:'2026-12-03'}],['日期范围',{start_date:'2026-12-02',end_date:'2026-12-05'}],['单日',{start_date:'2026-12-06',end_date:'2026-12-06'}],['日期范围无匹配',{start_date:'2027-01-01'}],
];
const combined:[string,Query][]=[
 ['组合：类型加日期加分页',{content_type:'image',start_date:'2026-12-04',page:'2',page_size:'2'}],
 ['组合：文本加附件加备案',{content_type:'text',attachment_status:'linked',filing_status:'algorithm_filed'}],
 ['组合：账号加任务加名称',{user_id:'ua1',task_id:'job-0',content_name:'首行'}],
 ['组合：用户查询加输入摘要加附件',{user_query:'甲用户',input_summary:'输入',attachment_status:'linked'}],
 ['组合：编号加登记编号',{content_id:'rec',produce_id:'pid-rec'}],
 ['组合：图片的附件、登记编号与备案',{content_type:'image',attachment_id:'img',produce_id:'-',filing_status:'not_recorded',page_size:'3'}],
 ['组合：全部筛选',{q:'rec',user_id:'ua1',user_query:'ua1',content_id:'rec-01',produce_id:'pid-rec-01',content_type:'text',content_name:'首行',task_id:'job-01',input_summary:'用户输入',attachment_status:'linked',attachment_id:'-',filing_status:'algorithm_filed',start_date:'2026-12-01',end_date:'2026-12-01'}],
 ['组合：筛选前后带空白',{q:'  rec-0  ',content_name:'  首行一 '}],
];
const byName=new Map<string,Query>([...single,...combined]);
const pick=(...names:string[])=>names.map(name=>{const query=byName.get(name);assert.ok(query,'unknown scenario '+name);return [name,query] as [string,Query];});
// The subset repeated for every other role and mode.
const perActor=['全部，默认分页','第 2 页，每页 5 条','q 命中编号','user_query 昵称','user_query 字面百分号','user_id 精确','content_type image','content_name 文本首行','input_summary 结果文本优先','attachment_status linked','filing_status algorithm_filed','日期范围','组合：类型加日期加分页','组合：文本加附件加备案','组合：账号加任务加名称','组合：用户查询加输入摘要加附件'];
const invalid:[string,Query][]=[['页码为 0',{page:'0'}],['每页 101',{page_size:'101'}],['日期无效',{start_date:'2026-02-30'}],['日期颠倒',{start_date:'2026-12-03',end_date:'2026-12-02'}],['类型无效',{content_type:'file'}],['备案状态无效',{filing_status:'filed'}],['输入摘要过长',{input_summary:'y'.repeat(161)}]];

test('content provenance list keeps every filter, page, permission and response field stable',async t=>{
 const pg=await localCaseDatabase(),db=new Database(pg.config,'provenance_list');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 await seed(db);
 const stores={plain:new PgProvenanceStore(db),history:new PgProvenanceStore(db,'历史快照'),examples:undefined as unknown as PgProvenanceStore};
 examples.push(...await localExamples(stores.history));
 stores.examples=new PgProvenanceStore(db,'历史快照',examples);
 const services={plain:new ContentProvenance(stores.plain,config,codec,sign),history:new ContentProvenance(stores.history,config,codec,sign),examples:new ContentProvenance(stores.examples,config,codec,sign)};
 // Rows are stored once under the digest of their exact JSON text; an entry lists the digests of the rows it returned, in order.
 // Row text, row order, total and paging fields therefore stay byte-exact without repeating each row in every page.
 const entries:object[]=[],rowTexts=new Map<string,string>();
 const digest=(row:object)=>{const text=JSON.stringify(row),key=createHash('sha256').update(text).digest('hex').slice(0,16);rowTexts.set(key,text);return key;};
 const run=async(mode:keyof typeof services,actor:string,name:string,query:Query)=>{
  let outcome:object;
  try{const result=await services[mode].list(actors[actor],query);outcome={result:{...result,items:result.items.map(digest)}};}
  catch(error){const e=error as {name?:string;kind?:string;code?:string;message?:string};outcome={error:{name:e.name,kind:e.kind,code:e.code,message:e.message}};}
  entries.push({mode,actor,name,query,...outcome});
  return outcome;
 };
 for(const [name,query] of [...single,...combined])await run('plain','root',name,query);
 for(const actor of ['adminA','dealerB','reviewerA','adminNone'])for(const [name,query] of pick(...perActor))await run('plain',actor,name,query);
 for(const actor of ['adminNoTenant','viewer'])await run('plain',actor,'无权限',{});
 for(const [name,query] of invalid)await run('plain','root','参数无效：'+name,query);
 // every page of a small page size, so that the order across pages is part of the contract
 for(const actor of ['root','adminA']){for(let page=1;page<=14;page++)await run('plain',actor,'逐页 '+page,{page:String(page),page_size:'2'});}
 for(const [name,query] of [...single,...combined])await run('history','root',name,query);
 for(const actor of ['adminA','dealerB'])for(const [name,query] of pick(...perActor,'全部，一页放下','task_id 历史任务','input_summary 历史任务输入'))await run('history',actor,name,query);
 for(const page of [1,2,3,4,5,6,7])await run('history','root','逐页 '+page,{page:String(page),page_size:'4'});
 for(const [name,query] of [...single,...combined])await run('examples','root',name,query);
 for(const actor of ['adminA','dealerB','adminNone'])for(const [name,query] of pick(...perActor,'全部，一页放下','input_summary 示例输入','input_summary 业务字段输入'))await run('examples',actor,name,query);
 for(const page of [1,2,3,4,5,6,7,8])await run('examples','root','逐页 '+page,{page:String(page),page_size:'4'});
 // user_query also searches e-mail addresses once the e-mail schema exists
 await db.transaction(client=>migrateComponent(client,'email',db.schema));
 await db.query("INSERT INTO email_accounts(email,account_id,password_hash,credential,allocation_subject,consent_version) VALUES('Alice@Example.test','ua1','h','c','s','v1'),('Other@Example.test','ub1','h','o','s2','v1')");
 for(const mode of ['plain','examples'] as const)for(const actor of ['root','adminA'])for(const user_query of ['ALICE@EXAMPLE','other@','alice'])await run(mode,actor,'用户查询邮箱 '+user_query,{user_query});

 const actual='{\n"rows":{\n'+[...rowTexts].map(([key,text])=>JSON.stringify(key)+':'+text).join(',\n')+'\n},\n"entries":[\n'+entries.map(entry=>JSON.stringify(entry)).join(',\n')+'\n]\n}\n';
 if(process.env.UPDATE_PROVENANCE_LIST_GOLDEN==='1')writeFileSync(goldenUrl,actual);
 const expected=readFileSync(goldenUrl,'utf8');
 const expectedEntries=(JSON.parse(expected) as {entries:Array<Record<string,unknown>>}).entries;
 assert.equal(entries.length,expectedEntries.length);
 for(const [index,entry] of entries.entries())assert.equal(JSON.stringify(entry),JSON.stringify(expectedEntries[index]),`entry ${index}: ${(entry as {mode:string;actor:string;name:string}).mode} / ${(entry as {actor:string}).actor} / ${(entry as {name:string}).name}`);
 assert.equal(actual,expected);

 // Readable anchors, independent of the golden file.
 const find=(mode:string,actor:string,name:string)=>entries.find(e=>(e as {mode:string}).mode===mode&&(e as {actor:string}).actor===actor&&(e as {name:string}).name===name) as {result:{total:number;items:string[]}};
 assert.equal(find('plain','root','全部，一页放下').result.total,13+6,'13 retained rows and the 6 ready images');
 assert.equal(find('history','root','全部，一页放下').result.total,13+6+3,'plus the completed historical answers not shadowed by a retained row');
 assert.equal(find('examples','root','全部，一页放下').result.total,13+6+3+1+3,'two repeated examples add a row each, and the repeated image example doubles twice');
 assert.equal(find('plain','root','超出末页').result.items.length,0);assert.equal(find('plain','root','超出末页').result.total,19);
});
