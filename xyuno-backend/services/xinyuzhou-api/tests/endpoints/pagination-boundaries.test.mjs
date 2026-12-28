import test from 'node:test';
import assert from 'node:assert/strict';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';

// 固定各列表接口当前的分页边界行为，只做回归保护，不代表这些行为是理想设计。
// 各接口的参数规则、错误码和越界处理本来就不统一（参见 BACKEND_ARCHITECTURE_TODO.md Q13），这里不做统一。
const promptContent={sections:[{id:'role',title:'角色',body:'你好 {{name}}',enabled:true,includeTitle:true,headingLevel:2}],variables:[{id:'name',name:'name',label:'名称',group:'',description:'',type:'text',source:'admin',required:true}],configText:'{}'};
const ids=value=>value.items.map(item=>item.id);

test('分页边界：客户端列表、目录与历史游标、管理端控制、公告、提示词、看板',async t=>{
 const f=await endpointFixture(t,'pagination_boundaries');
 const alice=(await f.account('alice')).account_id;await f.account('bob');
 const get=(path,expect={})=>f.call('GET',path,undefined,{actor:'alice',...expect});
 const rejected=(path,code,expect={})=>get(path,{status:400,code,...expect});

 await t.test('客户端列表 limit=101 被拒绝，limit=100 可用，非整数与非正数同样被拒绝',async()=>{
  const lists=['/library/albums','/library/collections','/library/likes','/library/history','/catalog/works','/social/users','/social/posts','/works','/personas','/conversations'];
  for(const list of lists){
   const path='/api/v1'+list;
   await rejected(path+'?limit=101','invalid_pagination');
   for(const bad of ['0','-1','1.5','abc'])await rejected(path+'?limit='+bad,'invalid_pagination');
   const full=await get(path+'?limit=100');assert.ok(Array.isArray(full.items),list);
   // 空串按缺省值 30 处理，不报错。
   assert.ok(Array.isArray((await get(path+'?limit=')).items),list);
  }
  const error=await get('/api/v1/library/albums?limit=101',{status:400,code:'invalid_pagination'});
  // Q13/D3 用户 2026-12-28 授权：分页与通用校验的英文消息改为中文完整句。
  assert.equal(error.error.message,'每页条数应为 1 至 100。');
  assert.equal((await get('/api/v1/library/albums?cursor='+'1'.repeat(161),{status:400,code:'invalid_pagination'})).error.message,'分页游标无效。');
 });

 await t.test('albums 游标翻页：105 条分别按 100 与 33 翻完，不重复不遗漏',async()=>{
  const created=[];
  for(let i=0;i<105;i++)created.push((await f.call('POST','/api/v1/library/albums',{name:'相册'+i},{actor:'alice'})).id);
  for(const limit of [100,33]){
   const seen=[],sizes=[];let cursor='';
   for(let guard=0;guard<10;guard++){
    const page=await get('/api/v1/library/albums?limit='+limit+(cursor?'&cursor='+encodeURIComponent(cursor):''));
    sizes.push(page.items.length);seen.push(...ids(page));
    if(page.next_cursor===null)break;
    assert.equal(page.items.length,limit,'中间页必须是满页');
    assert.equal(page.next_cursor,page.items.at(-1).id);
    cursor=page.next_cursor;
   }
   assert.deepEqual(sizes,limit===100?[100,5]:[33,33,33,6]);
   assert.equal(seen.length,105);assert.equal(new Set(seen).size,105,'没有重复');
   assert.deepEqual([...seen].sort(),[...created].sort(),'没有遗漏');
  }
  // 刚好一整页：不返回游标，不会多出空页。
  const exact=await get('/api/v1/library/albums?limit=100');assert.equal(exact.items.length,100);assert.notEqual(exact.next_cursor,null);
  // 游标长度上限 160；不存在的游标按「排在最后」处理，返回空页。
  await rejected('/api/v1/library/albums?cursor='+'x'.repeat(161),'invalid_pagination');
  assert.equal((await get('/api/v1/library/albums?cursor='+'x'.repeat(160))).items.length,0);
  const unknown=await get('/api/v1/library/albums?limit=2&cursor=nonexistent');assert.deepEqual([unknown.items.length,unknown.next_cursor],[0,null]);
 });

 await t.test('catalog/works 的排序值游标（Q11，D3 用户 2026-12-28 授权）与 library/history 的偏移游标：100000 为上限，越界返回 400',async()=>{
  for(let i=1;i<=5;i++){
   await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content,client_ref) VALUES($1,$2,'character',$3,'{}',$1)",['pw'+i,alice,'作品'+i]);
   await f.db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status,age_rating) VALUES($1,$2,$3,'character',$4,'{}','public','approved','general')",['pub'+i,alice,'pw'+i,'公开'+i]);
  }
  // 翻完 5 条：catalog/works 的游标是 `c.` 开头的不透明字符串（排序值 + id），不再是偏移量；翻页的不重不漏见 catalog-works-cursor.test.mjs。
  const seen=[];let cursor='0';
  for(let guard=0;guard<10;guard++){
   const page=await get('/api/v1/catalog/works?limit=2&cursor='+cursor,{actor:'bob'});
   seen.push(...ids(page));
   if(page.next_cursor===null)break;
   assert.match(page.next_cursor,/^c\./);cursor=encodeURIComponent(page.next_cursor);
  }
  assert.deepEqual([...seen].sort(),['pub1','pub2','pub3','pub4','pub5']);assert.equal(new Set(seen).size,5);
  const exact=await get('/api/v1/catalog/works?limit=5',{actor:'bob'});assert.deepEqual([exact.items.length,exact.next_cursor],[5,null]);
  const partial=await get('/api/v1/catalog/works?limit=4',{actor:'bob'});assert.equal(partial.items.length,4);assert.match(partial.next_cursor,/^c\./);
  // 旧的偏移游标（数字）不再接受：返回 400，而不是按偏移静默跳过或重复作品。
  for(const stale of ['6','100000','100001','abc','-1','1.5','1e3','0x10'])
   await get('/api/v1/catalog/works?cursor='+stale,{actor:'bob',status:400,code:'invalid_pagination'});
  const history='/api/v1/library/history';
  const atLimit=await get(history+'?cursor=100000',{actor:'bob'});assert.deepEqual([atLimit.items.length,atLimit.next_cursor],[0,null]);
  // Q13/D3 用户 2026-12-28 授权（PG15）：游标只接受 1 至 6 位十进制数字，其余返回 400 invalid_pagination（原为 invalid_amount，科学计数法与十六进制按数值通过）；纯空白仍等同偏移 0。
  for(const bad of ['100001','abc','-1','1.5','1e3','0x10','1234567','%2B1']){
   const error=await get(history+'?cursor='+bad,{actor:'bob',status:400,code:'invalid_pagination'});
   assert.equal(error.error.message,'分页参数无效。',history+' '+bad);
  }
  assert.deepEqual(ids(await get(history+'?cursor=%20',{actor:'bob'})),ids(await get(history+'?cursor=0',{actor:'bob'})),history+' 纯空白等同偏移 0');
  await rejected('/api/v1/catalog/works?cursor='+'1'.repeat(513),'invalid_pagination');
  await rejected(history+'?cursor='+'1'.repeat(161),'invalid_pagination');
 });
 await t.test('admin control：limit 的非整数返回 400、取整与 200 上限，offset 的边界',async()=>{
  await f.db.query("INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status) SELECT 'job-'||n,$1,'request-'||n,'polish','fixture','{}','pending' FROM generate_series(1,205) n",[alice]);
  await f.db.query("INSERT INTO business_action_ledger(id,action_id,action,capability_id,tenant_id,status,result,metadata) SELECT 'ledger-'||n,'ledger-'||n,'alpha','test.cap','tenant-a','completed','{}','{}' FROM generate_series(1,205) n");
  const control=(kind,query,expect={})=>f.call('GET','/admin/v1/'+kind+(query?'?'+query:''),undefined,{actor:'root',...expect});
  for(const kind of ['tasks','actions']){
   const size=async query=>(await control(kind,query)).items.length;
   assert.equal(await size(''),50,kind+' 缺省 50');
   assert.equal(await size('limit='),50,kind+' 空串按缺省处理');
   assert.equal(await size('limit=200'),200);
   assert.equal(await size('limit=1'),1);
   // Q13/D3 用户 2026-12-28 授权（PG15）：limit 只接受 1 至 200 的十进制整数，其余返回 400 invalid_pagination（原来超过 200 截断为 200，小于 1 取 1，1e2 与 2.0 按数值解析，纯空白取 1）。
   const capped=await control(kind,'limit=200');assert.notEqual(capped.next_cursor,null,kind+' 还有剩余时给出游标');
   for(const bad of ['abc','1.5','Infinity','-Infinity','0.5','201','500','1e2','2.0','0','-5','%20','%2B5','0x10'])
    assert.equal((await control(kind,'limit='+bad,{status:400,code:'invalid_pagination'})).error.message,'每页条数应为 1 至 200。',kind+' limit='+bad);
   // limit 与 offset 同时无效时先报 limit。
   await control(kind,'limit=abc&offset=abc',{status:400,code:'invalid_pagination'});
   // offset：非负整数；只要带了 offset 参数就按偏移分页，空串解析为 0；越界返回空页且不带 total。
   for(const bad of ['abc','1.5','-1'])await control(kind,'offset='+bad,{status:400,code:'invalid_pagination'}); // Q13/D3 用户 2026-12-28 授权：invalid_offset 改为 invalid_pagination
   assert.equal((await control(kind,'offset=')).offset,0,kind+' offset= 解析为 0');
   assert.equal((await control(kind,'limit=2')).offset,undefined,kind+' 不带 offset 时不返回 offset 与 total');
   const last=await control(kind,'limit=100&offset=200');assert.equal(last.items.length,5);assert.equal(last.offset,200);
   if(kind==='tasks')assert.equal(last.total,205);
   const past=await control(kind,'limit=100&offset=205');assert.deepEqual([past.items.length,past.next_cursor,past.offset],[0,null,205]);assert.equal(past.total,undefined,kind+' 越界页没有 total');
   assert.equal((await control(kind,'limit=2&offset=100000000')).items.length,0);
  }
  // 租户管理员读到同样的结果，不因身份不同而改变参数规则。
  await f.call('GET','/admin/v1/tasks?limit=abc',undefined,{actor:'dealer',status:400,code:'invalid_pagination'});
  await f.call('GET','/admin/v1/tasks?limit=201',undefined,{actor:'dealer',status:400,code:'invalid_pagination'});
  assert.equal((await f.call('GET','/admin/v1/tasks?limit=200',undefined,{actor:'dealer'})).items.length,200);
 });

 await t.test('公告：管理端与客户端的 page、page_size 边界',async()=>{
  const created=[];
  for(let i=0;i<5;i++)created.push((await f.call('POST','/admin/v1/product/announcements',{title:'公告'+i,content:'正文',expires_at:null},{actor:'dealer'})).id);
  for(const id of created.slice(0,3))await f.call('POST','/admin/v1/product/announcements/'+id+'/publish',{revision:1},{actor:'dealer'});
  const admin=(query,expect={})=>f.call('GET','/admin/v1/product/announcements'+(query?'?'+query:''),undefined,{actor:'dealer',...expect});
  const client=(query,expect={})=>get('/api/v1/announcements'+(query?'?'+query:''),expect);
  const adminFirst=await admin('page_size=2'),adminSecond=await admin('page=2&page_size=2'),adminThird=await admin('page=3&page_size=2');
  assert.deepEqual([adminFirst.items.length,adminSecond.items.length,adminThird.items.length],[2,2,1]);
  assert.deepEqual([adminFirst.total,adminSecond.total,adminThird.total],[5,5,5]);
  assert.deepEqual([...ids(adminFirst),...ids(adminSecond),...ids(adminThird)].sort(),[...created].sort(),'三页不重复不遗漏');
  const defaults=await admin('');assert.deepEqual([defaults.page,defaults.page_size,defaults.items.length],[1,20,5]);
  for(const outside of ['page=4&page_size=2','page=1000000']){const empty=await admin(outside);assert.deepEqual([empty.items.length,empty.total],[0,5],outside);}
  assert.equal((await admin('page_size=100')).page_size,100);
  assert.equal((await admin('status=published&page=2&page_size=2')).items.length,1);
  for(const bad of ['page=1000001','page=0','page=-1','page=1.5','page=abc','page=','page_size=0','page_size=101','page_size=1.5','page_size=abc','page_size='])
   assert.equal((await admin(bad,{status:400,code:'invalid_pagination'})).error.message,'分页参数无效。',bad); // Q13/D3 用户 2026-12-28 授权：invalid_page 改为 invalid_pagination
  await admin('status=bogus',{status:400,code:'invalid_status'});
  // 客户端只返回已上线的公告；total 是已发布总数，越界页为空。
  const clientFirst=await client('page_size=2'),clientSecond=await client('page=2&page_size=2'),clientThird=await client('page=3&page_size=2');
  assert.deepEqual([clientFirst.items.length,clientSecond.items.length,clientThird.items.length],[2,1,0]);
  assert.deepEqual([clientFirst.total,clientSecond.total,clientThird.total],[3,3,3]);
  assert.deepEqual([...ids(clientFirst),...ids(clientSecond)].sort(),[...created.slice(0,3)].sort());
  assert.deepEqual([clientThird.page,clientThird.page_size],[3,2]);
  for(const bad of ['page=1000001','page=0','page=1.5','page=abc','page_size=101','page_size='])await client(bad,{status:400,code:'invalid_pagination'});
 });

 await t.test('提示词：列表与记录的 page、page_size 边界',async()=>{
  const created=[];
  for(let i=0;i<3;i++)created.push((await f.call('POST','/admin/v1/product/prompts',{name:'方案'+i,purpose:'测试用途',tags:['中文'],visibility:'public',content:promptContent},{actor:'root',headers:{Origin:f.adminBase}})).id);
  const list=(query,expect={})=>f.call('GET','/admin/v1/product/prompts'+(query?'?'+query:''),undefined,{actor:'root',...expect});
  const first=await list('page_size=2'),second=await list('page=2&page_size=2'),third=await list('page=3&page_size=2');
  assert.deepEqual([first.items.length,second.items.length,third.items.length],[2,1,0]);
  assert.deepEqual([first.total,second.total,third.total],[3,3,3]);
  assert.deepEqual([...ids(first),...ids(second)].sort(),[...created].sort(),'翻页不重复不遗漏');
  const defaults=await list('');assert.deepEqual([defaults.page,defaults.page_size,defaults.items.length],[1,20,3]);
  const far=await list('page=1000000');assert.deepEqual([far.items.length,far.total,far.page],[0,3,1000000]);
  assert.equal((await list('page_size=100')).page_size,100);
  // Q13/D3 用户 2026-12-28 授权：分页参数错误统一用 invalid_pagination（原为 invalid、「整数参数超出范围。」）。
  for(const bad of ['page=1000001','page=0','page=-1','page=1.5','page=abc','page=','page_size=0','page_size=101','page_size=1.5','page_size=abc'])
   assert.equal((await list(bad,{status:400,code:'invalid_pagination'})).error.message,'分页参数无效。',bad);
  const records=(query,expect={})=>f.call('GET','/admin/v1/product/prompts/records?'+query,undefined,{actor:'root',...expect});
  const empty=await records('kind=export&page=2');assert.deepEqual([empty.items.length,empty.total,empty.page,empty.page_size],[0,0,2,20]);
  assert.equal((await records('kind=export&page=1000000')).page,1000000);
  for(const bad of ['kind=export&page=1000001','kind=send&page=0','kind=export&page_size=101','kind=export&page=abc'])await records(bad,{status:400,code:'invalid_pagination'});
  await records('kind=bogus',{status:400,code:'invalid_field'}); // Q13/D3 用户 2026-12-28 授权：提示词的选项错误由 invalid 改为 invalid_field
 });

 await t.test('看板：推流页码与失败明细页码越界都返回 400',async()=>{
  const dashboard=(query,expect={})=>f.call('GET','/admin/v1/product/dashboard?'+query,undefined,{actor:'dealer',...expect});
  const first=await dashboard('view=push&push_limit=2'),second=await dashboard('view=push&push_limit=2&push_page=2'),third=await dashboard('view=push&push_limit=2&push_page=3');
  assert.deepEqual([first.works.length,second.works.length,third.works.length],[2,2,1]);
  assert.deepEqual([first.push_total,second.push_total,third.push_total],[5,5,5]);
  assert.deepEqual([first.push_has_more,second.push_has_more,third.push_has_more],[true,true,false]);
  const seen=[...first.works,...second.works,...third.works].map(row=>row.id);
  assert.equal(new Set(seen).size,5,'没有重复');assert.deepEqual([...seen].sort(),['pub1','pub2','pub3','pub4','pub5']);
  const defaults=await dashboard('view=push');assert.deepEqual([defaults.push_page,defaults.push_page_size,defaults.works.length],[1,10,5]);
  const past=await dashboard('view=push&push_limit=2&push_page=4');assert.deepEqual([past.works.length,past.push_total,past.push_has_more,past.push_page],[0,5,false,4]);
  // Q13/D3 用户 2026-12-28 授权（PG15）：push_page 与 failure_page 一致，空串取 1，否则必须是 1 至 100000 的十进制整数，其余返回 400 invalid_pagination（原来小于 1 或无法解析按 1，超过 100000 截为 100000）。
  assert.equal((await dashboard('view=push&push_page=')).push_page,1);
  {const row=await dashboard('view=push&push_limit=2&push_page=100000');assert.deepEqual([row.push_page,row.works.length],[100000,0]);}
  for(const bad of ['0','-1','abc','1.5','100001','9999999999','1e2','%2B1','%201'])
   assert.equal((await dashboard('view=push&push_page='+bad,{status:400,code:'invalid_pagination'})).error.message,'分页参数无效。','push_page='+bad);
  // push_limit 严格校验：1 至 100 的整数。
  assert.equal((await dashboard('view=push&push_limit=100')).push_page_size,100);
  for(const bad of ['101','0','abc','1.5'])assert.equal((await dashboard('view=push&push_limit='+bad,{status:400,code:'invalid_pagination'})).error.message,'每页条数应为 1 至 100。',bad);
  // 失败明细：failure_page 1 至 100000，failure_limit 1 至 100，空串按缺省处理。
  const failures=(query,expect={})=>dashboard('view=failures&error_code=insufficient_balance'+(query?'&'+query:''),expect);
  const defaultFailures=await failures('');assert.deepEqual([defaultFailures.page,defaultFailures.page_size,defaultFailures.total],[1,10,0]);
  assert.equal((await failures('failure_page=100000')).page,100000);
  assert.equal((await failures('failure_page=')).page,1);
  assert.equal((await failures('failure_limit=100')).page_size,100);
  for(const bad of ['failure_page=100001','failure_page=0','failure_page=1.5','failure_page=abc','failure_limit=101','failure_limit=0','failure_limit=abc'])
   assert.equal((await failures(bad,{status:400,code:'invalid_pagination'})).error.message,'分页参数无效。',bad);
  await dashboard('view=failures&error_code=unknown',{status:400,code:'invalid_error_code'});
 });
});
