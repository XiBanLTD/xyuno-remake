import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
export const manifest=[];
const add=(methods,path,domain)=>{for(const method of methods.split('|'))manifest.push({method,path,domain});};
for(const[methods,path]of [['GET','/commerce/catalog'],['GET','/commerce/wallet'],['GET','/commerce/ledger'],['GET|POST','/commerce/orders'],['POST','/commerce/orders/:id/pay-sandbox'],['POST','/commerce/orders/:id/refund'],['GET','/commerce/memberships'],['GET|POST','/commerce/checkins'],['POST','/commerce/cdk/redeem'],['GET','/commerce/inventory'],['POST','/commerce/inventory/:id/equip'],['GET|POST','/commerce/withdrawals'],['GET','/commerce/earnings'],['GET','/growth/invite'],['POST','/growth/invite/bind'],['POST','/growth/invite/claim'],['GET','/growth/activities'],['POST','/growth/activities/:id/join'],['POST','/growth/activities/:id/claim'],['GET|POST','/creator/applications'],['GET|POST','/creator/reviews'],['GET','/creator/center'],['GET','/creator/works/:id/analysis'],['GET|POST','/reports'],['GET|POST','/support/tickets'],['GET|PATCH','/support/tickets/:id'],['POST','/support/tickets/:id/messages'],['POST','/account/deactivation'],['POST','/account/activity']])add(methods,'/api/v1'+path,'operations-commerce');
for(const path of ['overview','reviews','reviews/:id','publications','publications/:id','publications/:id/stats','creators','creators/:id','reports','reports/:id','tickets','tickets/:id','tickets/:id/assets/:asset','withdrawals','withdrawals/:id','activities','activities/:id','catalog','catalog/:id','accounts','accounts/export','accounts/:id','participations','participations/:id','earnings','earnings/:id','prices','billing','invite-policy','dashboard'])add('GET','/admin/v1/product/'+path,'admin-product');
// Q13/D3 用户 2026-12-28 授权（T16-2）：写方法按路径限定。决定类路径保留 POST 与 PATCH，其余只接受表中的方法，其他方法为 405。
for(const path of ['reviews/:id/decision','creators/:id/decision','reports/:id/resolve','withdrawals/:id/decision','participations/:id/decision'])add('POST|PATCH','/admin/v1/product/'+path,'admin-product');
for(const path of ['tickets/:id/messages','earnings/:id/settle','activities','catalog','cdk','prices','invite-policy','dashboard/push-weights','publications/:id/takedown','accounts/batch-suspend'])add('POST','/admin/v1/product/'+path,'admin-product');
for(const path of ['activities/:id','catalog/:id','accounts/:id'])add('PATCH','/admin/v1/product/'+path,'admin-product');
for(const[methods,path]of [['GET|POST','capabilities'],['PATCH','capabilities/:id'],['GET','tasks'],['GET','actions']])add(methods,'/admin/v1/'+path,'admin-control');
export const uncovered=[];

test('HTTP commerce, growth, creator, support and admin workflows preserve ledger and tenant scope',async t=>{
 const f=await endpointFixture(t,'operations-commerce',{clientReporting:true});const alice={...await f.account('alice')},bob={...await f.account('bob')},carol={...await f.account('carol')};for(const a of [alice,bob,carol])a.id=a.account_id;
 const verifyJson=(value)=>assert.ok(value&&typeof value==='object','endpoint returns a JSON object');
 const user=(method,path,body={},options={})=>f.call(method,'/api/v1'+path,method==='GET'?undefined:body,{actor:'alice',status:200,verify:verifyJson,...options,route:'/api/v1'+(options.route||path.split('?')[0])});
 const admin=(method,path,body={},options={})=>f.call(method,'/admin/v1/product'+path,method==='GET'?undefined:body,{actor:'dealer',status:200,verify:verifyJson,...options,route:'/admin/v1/product'+(options.route||path.split('?')[0])});
 const archived=process.env.XYUNO_TEST_CASE_ARCHIVE==='1';
 const workflowKinds=['creators','reviews','reports'];
 if(archived) for(const [source,action] of [['creator','approve'],['publication','publish'],['report','none']]) {
  const flow=await admin('POST','/workflows',{tenant_id:'tenant-a',domain:source==='publication'?'review':source,source,
    config:{name:source,actions:[action],reviewers:['operator-root'],reasons:[],checks:[]}},{actor:'root'});
  await admin('POST','/workflows/'+flow.id+'/publish',{revision:flow.revision},{actor:'root'});
 }
 const detail=(kind,id,options={})=>admin('GET',`/${kind}/${id}`,{}, {route:`/${kind}/:id`,...(archived&&workflowKinds.includes(kind)?{actor:'root'}:{}),...options});
 const decide=async(kind,id,method,body)=>{
  const operation=kind==='reports'?'resolve':'decision',path=`/${kind}/${id}/${operation}`,route=`/${kind}/:id/${operation}`;
  if(!archived || !workflowKinds.includes(kind)) return admin(method,path,body,{route});
  await admin(method,path,body,{actor:'root',route,status:409,code:'workflow_decision_required'});
  const {work_order_id}=await detail(kind,id);
  const order=await admin('GET','/work-orders/'+work_order_id,{}, {actor:'root'});
  const decision=kind==='reports'?{conclusion:'upheld',action:body.action,reason:body.resolution}
    :{conclusion:body.status,reason:body.reason,age_rating:body.age_rating};
  const completed=await admin('POST','/work-orders/'+order.id+'/decide',{revision:order.revision,...decision},{actor:'root'});
  assert.equal(completed.state,'completed',completed.error);
 };
 const completed=async(account)=>{const conversation='conv_'+randomUUID(),request=randomUUID();await f.db.query("INSERT INTO conversations(id,account_id,title,kind,work_snapshot) VALUES($1,$2,'HTTP fixture','character','{}')",[conversation,account.id]);await f.db.query("INSERT INTO generation_jobs(id,account_id,conversation_id,request_id,kind,fingerprint,input,status,result) VALUES($1,$2,$3,$4,'turn','endpoint-fixture','{}','completed','{}')",['job_'+randomUUID(),account.id,conversation,request]);await f.db.query("INSERT INTO messages(id,conversation_id,seq,role,content,request_id) VALUES($1,$2,1,'assistant','完成对话',$3)",['msg_'+randomUUID(),conversation,request]);};
 await user('POST','/account/activity',{visit_id:randomUUID(),sequence:1,active_ms:0,active:true});
 const creator=await user('POST','/creator/applications',{statement:'HTTP创作者申请'});await user('GET','/creator/applications');await detail('creators',creator.id);await decide('creators',creator.id,'POST',{status:'approved'});
 const rejected=await user('POST','/creator/applications',{statement:'另一份申请'},{actor:'bob'});await decide('creators',rejected.id,'PATCH',{status:'rejected',reason:'补充资料'});
 const topup=await admin('POST','/catalog',{name:'HTTP积分包',kind:'credits',price:0,config:{credits:20000000}});await admin('PATCH',`/catalog/${topup.id}`,{name:'HTTP积分包更新'},{route:'/catalog/:id'});/* Q13/D3 用户 2026-12-28 授权（T16-2）：目录项更新只接受 PATCH，创建只接受 POST，其他方法 405。 */await admin('POST',`/catalog/${topup.id}`,{enabled:true},{status:405,code:'method_not_allowed',route:'/catalog/:id'});await admin('PATCH','/catalog',{name:'PATCH创建积分包',kind:'credits',price:0,config:{credits:1}},{status:405,code:'method_not_allowed'});const extra=await admin('POST','/catalog',{name:'第二积分包',kind:'credits',price:0,config:{credits:1}});assert.ok(extra.id);
 const buy=async(product,actor='alice')=>{const order=await user('POST','/commerce/orders',{product_id:product.id},{actor});const paid=await user('POST',`/commerce/orders/${order.id}/pay-sandbox`,{},{actor,route:'/commerce/orders/:id/pay-sandbox'});assert.equal(paid.status,'paid');return order;};
 await buy(topup);await buy(topup,'bob');await user('POST','/commerce/orders',{product_id:topup.id},{actor:'reader',status:403,code:'permission_denied'});await user('POST','/commerce/orders',{product_id:topup.id},{actor:'carol',status:404,code:'not_found'});await user('GET','/commerce/catalog');await user('GET','/commerce/orders');await user('GET','/commerce/ledger');assert.equal(Number((await user('GET','/commerce/wallet')).balance),20000000);
 const membership=await admin('POST','/catalog',{name:'HTTP月卡',kind:'membership',price:1000,config:{days:30}}),memberOrder=await buy(membership);assert.equal((await user('GET','/commerce/memberships')).active,true);await user('POST',`/commerce/orders/${memberOrder.id}/refund`,{},{route:'/commerce/orders/:id/refund'});
 const decoration=await admin('POST','/catalog',{name:'HTTP装扮',kind:'decoration',price:10,config:{slot:'theme',value:'sky'}});await buy(decoration);const inventory=await user('GET','/commerce/inventory');await user('POST',`/commerce/inventory/${inventory.items[0].id}/equip`,{equipped:true},{route:'/commerce/inventory/:id/equip'});
 await user('GET','/commerce/checkins');const key=randomUUID();const checkin=await user('POST','/commerce/checkins',{}, {key});assert.deepEqual(await user('POST','/commerce/checkins',{}, {key}),checkin);
 await admin('PATCH','/cdk',{amount:100,max_uses:1},{status:405,code:'method_not_allowed'});for(const round of [1,2]){const cdk=await admin('POST','/cdk',{amount:100,max_uses:1});await user('POST','/commerce/cdk/redeem',{code:cdk.code});}
 const revenueProduct=await admin('POST','/catalog',{name:'HTTP分账',kind:'membership',price:1000000,config:{days:1},beneficiary_id:alice.id,share_bps:5000});await buy(revenueProduct,'bob');const earning=(await user('GET','/commerce/earnings')).items[0];await detail('earnings',earning.id);await f.db.query("UPDATE product_earnings SET available_at=now()-interval '1 second' WHERE id=$1",[earning.id]);await admin('POST',`/earnings/${earning.id}/settle`,{},{route:'/earnings/:id/settle'});await admin('PATCH',`/earnings/${earning.id}/settle`,{},{status:405,code:'method_not_allowed',route:'/earnings/:id/settle'});
 for(const method of ['POST','PATCH']){const withdrawal=await user('POST','/commerce/withdrawals',{amount:100000});await detail('withdrawals',withdrawal.id);await decide('withdrawals',withdrawal.id,method,{status:'rejected',reason:'沙箱退回'});}await user('GET','/commerce/withdrawals');
 let participation;
 for(const method of ['POST','PATCH']){const activity=await admin('POST','/activities',{title:'HTTP活动'+method,primary_reward:10,secondary_reward:20});/* Q13/D3 用户 2026-12-28 授权（T16-1、T16-4）：活动、目录没有详情读取，多余路径段为 404。 */await detail('activities',activity.id,{status:404,code:'not_found'});await admin('POST',`/activities/${activity.id}`,{description:'更新描述'},{status:405,code:'method_not_allowed',route:'/activities/:id'});await admin('PATCH',`/activities/${activity.id}`,{description:'更新描述'},{route:'/activities/:id'});participation=await user('POST',`/growth/activities/${activity.id}/join`,{evidence:'参与说明'},{route:'/growth/activities/:id/join'});await detail('participations',participation.id);await decide('participations',participation.id,method,{status:'approved'});await user('POST',`/growth/activities/${activity.id}/claim`,{stage:'primary'},{route:'/growth/activities/:id/claim'});await completed(alice);await user('POST',`/growth/activities/${activity.id}/claim`,{stage:'secondary'},{route:'/growth/activities/:id/claim'});}await user('GET','/growth/activities');
 await admin('POST','/invite-policy',{bind_reward:10,conversation_reward:20,enabled:true});await admin('PATCH','/invite-policy',{bind_reward:10,conversation_reward:20,enabled:true},{status:405,code:'method_not_allowed'});await admin('GET','/invite-policy');const invite=await user('GET','/growth/invite');await user('POST','/growth/invite/bind',{code:invite.code},{actor:'bob'});await completed(bob);await user('POST','/growth/invite/claim',{account_id:bob.id});
 // Creator review uses actual HTTP work creation and submit flow, never an invented review row.
 const work=await user('POST','/works',{kind:'character',name:'HTTP审核角色',content:{identity:'测试角色',opening:'你好'}});let publication=await user('POST','/creator/reviews',{work_id:work.id,visibility:'public'});await user('GET','/creator/reviews');await detail('reviews',publication.review_id);await decide('reviews',publication.review_id,'POST',{status:'approved',age_rating:'general'});publication=await detail('publications',publication.id);await admin('GET',`/publications/${publication.id}/stats`,{},{route:'/publications/:id/stats'});
  // F2：创作者中心与单作品分析只读本人的数据；未通过审核的创作者、他人的作品、越界的周期都有明确拒绝。
 await user('GET','/creator/center',undefined,{verify:r=>{assert.equal(r.page,1);assert.ok(Array.isArray(r.entries));assert.equal(r.enabled,false);}});
 await user('GET','/creator/center?range=week',undefined,{route:'/creator/center',status:400,code:'invalid_range'});
 await user('GET','/creator/center',undefined,{actor:'bob',status:403,code:'permission_denied'});
 const analysisPath=`/creator/works/${publication.id}/analysis`;
 await user('GET',analysisPath,undefined,{route:'/creator/works/:id/analysis',verify:r=>{assert.equal(r.name,'HTTP审核角色');assert.equal(r.daily.length,7);}});
 await user('GET',analysisPath+'?days=14',undefined,{route:'/creator/works/:id/analysis',status:400,code:'invalid_range'});
 await user('GET',analysisPath,undefined,{actor:'bob',route:'/creator/works/:id/analysis',status:404,code:'not_found'});
 const second=await user('POST','/creator/reviews',{work_id:work.id,visibility:'public'});await decide('reviews',second.review_id,'PATCH',{status:'rejected',reason:'暂不更新'});
 for(const method of ['POST','PATCH']){const report=await user('POST','/reports',{target_type:'account',target_id:bob.id,reason:'HTTP举报'});await detail('reports',report.id);await decide('reports',report.id,method,{resolution:'已核实',action:'none'});}await user('GET','/reports');
 const ticket=await user('POST','/support/tickets',{subject:'HTTP支持工单',text:'需要协助'});await user('GET','/support/tickets');await user('GET',`/support/tickets/${ticket.id}`,{},{route:'/support/tickets/:id'});await detail('tickets',ticket.id);await admin('POST',`/tickets/${ticket.id}/messages`,{text:'运营答复POST'},{route:'/tickets/:id/messages'});await admin('PATCH',`/tickets/${ticket.id}/messages`,{text:'运营答复PATCH'},{status:405,code:'method_not_allowed',route:'/tickets/:id/messages'});await user('POST',`/support/tickets/${ticket.id}/messages`,{text:'用户补充'},{route:'/support/tickets/:id/messages'});await user('PATCH',`/support/tickets/${ticket.id}`,{status:'closed'},{route:'/support/tickets/:id'});
 // Real attachment ownership is resolved before storage availability is checked.
 const asset='asset_'+randomUUID();await f.db.query("INSERT INTO assets(id,account_id,object_key,width,height,bytes,status) VALUES($1,$2,$3,1,1,8,'ready')",[asset,alice.id,'fixture/support.png']);await f.db.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES($1,$2,'upload',$1)",[asset,alice.id]);await user('PATCH',`/support/tickets/${ticket.id}`,{status:'open'},{route:'/support/tickets/:id'});await user('POST',`/support/tickets/${ticket.id}/messages`,{text:'带附件补充',attachments:[asset]},{route:'/support/tickets/:id/messages'});await admin('GET',`/tickets/${ticket.id}/assets/${asset}`,{},{route:'/tickets/:id/assets/:asset'});
 // All dashboard views execute aggregates; Q13/D3 用户 2026-12-28 授权（T16-2）：推送权重、价格只接受 POST（PATCH 为 405），仍保留 dealer 权限传递。
 for(const view of ['overview','realtime','features','users','works','push'])await admin('GET','/dashboard?view='+view);
 const revokeWeight={publication_id:publication.id,action:'revoke',reason:'验证运营权限传递'};
 await admin('POST','/dashboard/push-weights',revokeWeight,{actor:'dealer',status:403,code:'permission_denied',headers:{'X-Review-Actor':Buffer.from(JSON.stringify({role:'superadmin',id:'forged'})).toString('base64url')}});
 const permissionResult=await admin('POST','/dashboard/push-weights',revokeWeight,{actor:'mk-dashboard-fixture'});
 await admin('PATCH','/dashboard/push-weights',revokeWeight,{actor:'root',status:405,code:'method_not_allowed'});
 assert.equal(permissionResult.items[0].publication_id,publication.id);
 for(const action of ['boost','revoke'])await admin('POST','/dashboard/push-weights',{publication_id:publication.id,action,multiplier_bps:15000,reason:'HTTP权重'},{actor:'root'});
 await admin('PATCH',`/publications/${publication.id}/takedown`,{revision:publication.revision,reason:'下架'},{status:405,code:'method_not_allowed',route:'/publications/:id/takedown'});await admin('POST',`/publications/${publication.id}/takedown`,{revision:publication.revision,reason:'下架'},{route:'/publications/:id/takedown'});
 await admin('PATCH','/prices',{model:'endpoint-model',mode:'per_success',unit_price:10,max_charge:100,revision:0},{actor:'root',status:405,code:'method_not_allowed'});
 for(const [method,revision] of [['POST',0],['POST',1]]){
  const requested={model:'endpoint-model',mode:'per_success',unit_price:10,max_charge:100,revision};
  await admin(method,'/prices',requested,{actor:'dealer',status:403,code:'permission_denied'});
  await admin(method,'/prices',requested,{actor:'alice',status:401,code:'permission_denied'});
  const price=await admin(method,'/prices',requested,{actor:'root'});
  assert.equal(price.revision,revision+1);
 }
 await admin('GET','/prices',{}, {actor:'dealer',status:403,code:'permission_denied'});
 await admin('GET','/prices',{}, {actor:'alice',status:401,code:'permission_denied'});
 const currentPrices=await admin('GET','/prices',{}, {actor:'root'});
 assert.equal(currentPrices.items.find(row=>row.model==='endpoint-model')?.revision,2);
 await admin('GET','/billing?account_id='+alice.id);await detail('catalog',topup.id,{status:404,code:'not_found'});
 for(const resource of ['overview','reviews','publications','creators','reports','tickets','withdrawals','activities','catalog','participations','earnings','accounts'])await admin('GET','/'+resource);
 if(archived){
  const deadline=performance.now()+8000;
  const reports=async()=>Number((await f.db.query(`SELECT count(DISTINCT account_id)::int n
    FROM client_reporting_outbox WHERE stream='account.summary' AND account_id=ANY($1::text[]) AND state='acked'`,[[alice.id,carol.id]])).rows[0].n);
  while(await reports()!==2 && performance.now()<deadline)await delay(50);
  assert.equal(await reports(),2,'Client reports both synthetic accounts before the tenant-scoped Business reads');
 }
 const exported=await admin('GET','/accounts/export');assert.match(exported.csv,/账号ID/);await detail('accounts',alice.id);await detail('accounts',carol.id,{status:404,code:'not_found'});
 await admin('POST',`/accounts/${bob.id}`,{status:'suspended',reason:'HTTP测试'},{status:405,code:'method_not_allowed',route:'/accounts/:id'});await admin('PATCH',`/accounts/${bob.id}`,{status:'suspended',reason:'HTTP停用'},{route:'/accounts/:id'});await admin('PATCH',`/accounts/${bob.id}`,{status:'active',reason:'HTTP恢复'},{route:'/accounts/:id'});
 await admin('PATCH','/accounts/batch-suspend',{ids:[bob.id],reason:'HTTP批量'},{status:405,code:'method_not_allowed'});await admin('POST','/accounts/batch-suspend',{ids:[bob.id],reason:'HTTP批量'});
 const policy=await f.call('POST','/admin/v1/capabilities',{capability_id:'work.create',state:'enabled',enabled:true},{actor:'root',status:200,route:'/admin/v1/capabilities'});await f.call('PATCH','/admin/v1/capabilities/'+policy.id,{capability_id:'work.create',state:'enabled',enabled:true,revision:policy.revision},{actor:'root',status:200,route:'/admin/v1/capabilities/:id'});
 for(const resource of ['capabilities','tasks','actions'])await f.call('GET','/admin/v1/'+resource,undefined,{actor:'root',status:200,route:'/admin/v1/'+resource});
 const deletionKey=randomUUID();await user('POST','/account/deactivation',{confirmation:'DELETE'},{actor:'carol',key:deletionKey});assert.equal((await f.db.query('SELECT product_status FROM accounts WHERE id=$1',[carol.id])).rows[0].product_status,'deactivated');await user('POST','/account/deactivation',{confirmation:'DELETE'},{actor:'carol',key:deletionKey});

 // Full-data mode also mutates resources that existed in the restored local
 // database, rather than claiming new fixture records cover historical rows.
 if(f.databaseFixture?.mode==='restored-full-data'){
  const legacy=(await f.db.query("SELECT id,tenant_id,product_status FROM accounts WHERE tenant_id NOT IN ('tenant-a','tenant-b') AND product_status='active' ORDER BY id LIMIT 1")).rows[0];
  assert.ok(!!legacy,'Full local copy contains a pre-existing active account');
  const accountDigest=async()=> (await f.db.query('SELECT md5(row_to_json(a)::text) AS digest FROM accounts a WHERE id=$1',[legacy.id])).rows[0].digest;
  const beforeDenied=await accountDigest();
  await admin('PATCH','/accounts/'+legacy.id,{status:'suspended',reason:'Must be rejected across tenant',expected_status:'active'},{route:'/accounts/:id',status:404,code:'not_found'});
  assert.equal(await accountDigest(),beforeDenied,'Cross-tenant account write leaves restored record unchanged');
  const suspendKey=randomUUID(),suspendBody={status:'suspended',reason:'Isolated restored-data acceptance',expected_status:'active'};
  const operationCount=async()=>Number((await f.db.query("SELECT count(*) AS n FROM product_operations WHERE resource_id=$1 AND action='account_suspend'",[legacy.id])).rows[0].n);
  const beforeOperations=await operationCount();
  await admin('PATCH','/accounts/'+legacy.id,suspendBody,{actor:'root',key:suspendKey,route:'/accounts/:id',verify:r=>assert.equal(r.product_status,'suspended')});
  await admin('PATCH','/accounts/'+legacy.id,suspendBody,{actor:'root',key:suspendKey,route:'/accounts/:id',verify:r=>assert.equal(r.product_status,'suspended')});
  assert.equal(await operationCount(),beforeOperations+1,'Existing account replay does not repeat audit side effects');
  const suspendedDigest=await accountDigest();
  await admin('PATCH','/accounts/'+legacy.id,{status:'active',expected_status:'active'},{actor:'root',route:'/accounts/:id',status:409,code:'status_conflict'});
  assert.equal(await accountDigest(),suspendedDigest,'Stale status writes roll back without changing restored account');
  await admin('PATCH','/accounts/'+legacy.id,{status:'active',expected_status:'suspended'},{actor:'root',route:'/accounts/:id',verify:r=>assert.equal(r.product_status,'active')});
  const legacyTicket=(await f.db.query("SELECT t.id,t.account_id,t.status,a.tenant_id,a.upstream_user_id FROM product_tickets t JOIN accounts a ON a.id=t.account_id WHERE a.tenant_id NOT IN ('tenant-a','tenant-b') AND a.product_status='active' ORDER BY t.id LIMIT 1")).rows[0];
  assert.ok(!!legacyTicket,'Full local copy contains a pre-existing support ticket');
  const ticketDigest=async()=> (await f.db.query('SELECT md5(row_to_json(t)::text) AS digest FROM product_tickets t WHERE id=$1',[legacyTicket.id])).rows[0].digest;
  const beforeTicket=await ticketDigest();
  await admin('POST','/tickets/'+legacyTicket.id+'/messages',{text:'Must be rejected across tenant'},{route:'/tickets/:id/messages',status:404,code:'not_found'});
  assert.equal(await ticketDigest(),beforeTicket,'Rejected restored-ticket write changes no ticket fields');
  const token='sk-restored-support-'+randomUUID();f.tokens.restored_support=token;
  f.identities.set(token,{tenant_id:legacyTicket.tenant_id,user_id:legacyTicket.upstream_user_id,application_id:'app-fixture',token_id:'key-restored-support',scopes:['history:read','history:write','chat:text']});
  await user('PATCH','/support/tickets/'+legacyTicket.id,{status:'open'},{actor:'restored_support',route:'/support/tickets/:id'});
  const messageCount=async()=>Number((await f.db.query('SELECT count(*) AS n FROM product_ticket_messages WHERE ticket_id=$1',[legacyTicket.id])).rows[0].n);
  const beforeMessages=await messageCount(),userKey=randomUUID(),replyKey=randomUUID();
  for(let i=0;i<2;i++)await user('POST','/support/tickets/'+legacyTicket.id+'/messages',{text:'Isolated restored-ticket user reply'},{actor:'restored_support',key:userKey,route:'/support/tickets/:id/messages',verify:r=>assert.equal(r.text,'Isolated restored-ticket user reply')});
  assert.equal(await messageCount(),beforeMessages+1,'Existing ticket user replay inserts one message');
  for(let i=0;i<2;i++)await admin('POST','/tickets/'+legacyTicket.id+'/messages',{text:'Isolated restored-ticket operator reply'},{actor:'root',key:replyKey,route:'/tickets/:id/messages',verify:r=>assert.equal(r.text,'Isolated restored-ticket operator reply')});
  assert.equal(await messageCount(),beforeMessages+2,'Existing ticket operator replay inserts one message');
  assert.equal((await f.db.query('SELECT status FROM product_tickets WHERE id=$1',[legacyTicket.id])).rows[0].status,'answered');
 }
 const observed=new Set(f.report.filter(item=>item.passed).map(item=>item.method+' '+item.route));assert.deepEqual(manifest.filter(item=>!observed.has(item.method+' '+item.path)),[],'each declared endpoint method is actually exercised');
 if(process.env.XYUNO_TEST_CASE_ARCHIVE==='1'){
  const domains=(await f.adminServer.business.db.query("SELECT DISTINCT domain FROM business_archive.case_files WHERE tenant_id='tenant-a' ORDER BY domain")).rows.map(r=>r.domain);
  assert.deepEqual(domains,['creator','participation','report','review','support','withdrawal']);
  const confirmed=(await f.adminServer.business.db.query("SELECT count(DISTINCT domain)::int count FROM business_archive.case_decisions WHERE state='applied'")).rows[0].count;
  assert.equal(confirmed,5);
 }

});
