import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHmac,createHash} from 'node:crypto';
import {localPilotDatabase} from '../helpers/local-pilot-database.mjs';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
const ROOT='/admin/v1/product/registration-invites';
const manifest=[['GET','/api/v1/auth/capabilities'],['GET','/api/v1/auth/session'],['POST','/api/v1/auth/exchange'],['POST','/api/v1/auth/logout'],['POST','/api/v1/auth/email-code'],['POST','/api/v1/auth/register'],['POST','/api/v1/auth/login'],['POST','/api/v1/auth/appeal'],['GET',ROOT],['POST',ROOT],['PATCH',ROOT+'/:id'],['DELETE',ROOT+'/:id']].map(([method,path])=>({method,path,domain:'authentication'}));

test('authentication HTTP endpoints complete registration, cookie rotation, logout, appeal and invite administration',async t=>{
 const deliveries=[],allocations=new Map();let fixture,allowDealer=true,failMail=false;
 const config={appId:'pa_fixture_'+randomBytes(6).toString('hex'),legalVersion:'endpoint-legal-v1',publicOrigin:'http://127.0.0.1',mailer:async input=>{if(failMail)throw new Error('simulated provider offline');deliveries.push(input);return{requestId:'mock-delivery'};},provision:async subject=>{
  if(!allocations.has(subject)){const id=randomBytes(12).toString('hex');allocations.set(subject,{app_id:config.appId,device_id:'device_'+id,tenant_id:'tenant-a',key_id:'key_'+id,issued_sk:'sk-'+id+'.'+randomBytes(32).toString('hex')});}
  const value=allocations.get(subject);fixture.identities.set(value.issued_sk,{tenant_id:value.tenant_id,user_id:value.device_id,application_id:value.app_id,token_id:value.key_id,scopes:['history:read','history:write','chat:text']});return value;
 }};
 const f=fixture=await endpointFixture(t,'auth',{createTestDatabase:process.env.XYUNO_PILOT_LOCAL_PG==='1'?localPilotDatabase:undefined,config:{emailAuth:config},upstreamHandler:async(req,res)=>{
  if(req.url!=='/api/access?application_id='+config.appId)return false;res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({applications:allowDealer?[{id:config.appId,dealer_id:'tenant-a',disabled:0}]:[]}));return true;
 }});
 if(f.reviewPeer.origin){
  const delegated=Buffer.from(JSON.stringify({id:'fixture-root',role:'superadmin',tenant_id:null,registration_app_id:config.appId+'_other'})).toString('base64url');
  const mismatch=await fetch(f.reviewPeer.origin+'/internal/v1/business-admin/product/registration-invites',{headers:{Authorization:'Bearer '+f.reviewPeer.token,'X-Review-Actor':delegated}});
  assert.equal(mismatch.status,403);
  assert.equal((await mismatch.json()).code,'permission_denied');
 }
 const auth=(method,action,body,expect={})=>f.call(method,'/api/v1/auth/'+action,body,{actor:null,route:'/api/v1/auth/'+action,...expect});
 const admin=(method,suffix,body,expect={})=>f.call(method,ROOT+suffix,body,{actor:'root',route:ROOT+(suffix&&suffix[0]!=='?'?'/:id':''),...expect});
 await auth('GET','capabilities',undefined,{verify:r=>{assert.equal(r.email,true);assert.equal(r.registration,true);assert.equal(r.registration_identity_required,true);assert.equal(r.code_digits,4);assert.equal(r.password_reset,true);assert.equal(r.reset_code_digits,6);}});
 await auth('GET','session',undefined,{status:401,code:'session_expired'});
 await admin('GET','',undefined,{actor:null,status:401,code:'unauthorized'});
 await f.db.query(`INSERT INTO product_invite_policies(tenant_id,enabled,updated_by) VALUES
   ('tenant-a',true,'fixture'),('tenant-b',true,'fixture'),('invite-disabled',false,'fixture')
   ON CONFLICT(tenant_id) DO UPDATE SET enabled=excluded.enabled`);
 const batch={count:4,policy_tenant_id:'tenant-a',share_text:'欢迎参加内测 🎉'};
 await admin('POST','',{count:4},{status:400,code:'invalid_invite_policy'});
 for(const policy_tenant_id of ['invite-disabled','missing-invite-policy'])
  await admin('POST','',{...batch,policy_tenant_id},{status:409,code:'invite_policy_unavailable'});
 await admin('POST','',{...batch,policy_tenant_id:'tenant-b'},{actor:'dealer',status:403,code:'permission_denied'});
 const created=await admin('POST','',batch,{key:'auth_invites_once',verify:r=>{
  assert.equal(r.items.length,4);
  assert.equal(new Set(r.items.map(item=>item.code)).size,4);
  assert.ok(r.items.every(item=>item.state==='active'&&item.revision===0&&/^(?:[A-F0-9]{4}-){4}[A-F0-9]{4}$/.test(item.code)));
  assert.ok(r.items.every(item=>item.share_text===batch.share_text&&item.policy_tenant_id===batch.policy_tenant_id));
 }});
 await admin('POST','',batch,{key:'auth_invites_once',verify:r=>assert.deepEqual(r,created)});
 for(const change of [{count:3},{share_text:'另一个批次 🎈'},{policy_tenant_id:'tenant-b'}])
  await admin('POST','',{...batch,...change},{key:'auth_invites_once',status:409,code:'idempotency_conflict'});
 await admin('GET','',undefined,{verify:r=>{
  assert.equal(r.items.length,4);
  const tenants=r.policies.map(p=>p.tenant_id);
  assert.ok(tenants.includes('tenant-a')&&tenants.includes('tenant-b')&&!tenants.includes('invite-disabled'));
 }});
 await admin('GET','',undefined,{actor:'dealer',verify:r=>{
  assert.equal(r.items.length,4);
  assert.deepEqual(r.policies.map(p=>p.tenant_id),['tenant-a']);
 }});
 const foreignBatch=await admin('POST','',{count:1,policy_tenant_id:'tenant-b'},{verify:r=>{
  assert.equal(r.items.length,1);assert.ok(!created.items.some(row=>row.code===r.items[0].code));
 }});
 const foreignInvite=foreignBatch.items[0];
 await admin('GET','',undefined,{actor:'dealer',verify:r=>assert.ok(!r.items.some(row=>row.id===foreignInvite.id))});
 await admin('PATCH','/'+foreignInvite.id,{revision:0,share_text:'无权编辑'},{actor:'dealer',status:404,code:'not_found'});
 const legacyResult={items:[{id:'900000000',code:'1234AABB5566CCDD7788'}]};
 const legacyFingerprint=createHash('sha256').update(JSON.stringify([config.appId,'POST',ROOT,1])).digest('hex');
 await f.db.query('INSERT INTO registration_invite_actions(actor_id,request_id,fingerprint,response) VALUES ($1,$2,$3,$4)',[
  'operator-root','legacy_invite_retry',legacyFingerprint,legacyResult
 ]);
 await admin('POST','',{count:1},{key:'legacy_invite_retry',verify:r=>assert.deepEqual(r,legacyResult)});
 const editable=created.items[2],edit={revision:0,share_text:'专属内测邀请 💌\n请使用以下邀请码'};
 await admin('PATCH','/'+editable.id,{revision:0,share_text:' '},{status:400,code:'invalid_share_text'});
 const edited=await admin('PATCH','/'+editable.id,edit,{key:'auth_invite_edit',verify:r=>{
  assert.equal(r.code,editable.code);assert.equal(r.revision,1);assert.equal(r.share_text,edit.share_text);assert.equal(r.policy_tenant_id,'tenant-a');
 }});
 await admin('PATCH','/'+editable.id,edit,{key:'auth_invite_edit',verify:r=>assert.deepEqual(r,edited)});
 await admin('PATCH','/'+editable.id,{...edit,share_text:'覆盖'}, {status:409,code:'revision_conflict'});
 await admin('GET','',undefined,{verify:r=>assert.deepEqual(r.items.find(item=>item.id===editable.id),edited)});
 allowDealer=false;await admin('GET','',undefined,{actor:'dealer',status:403,code:'permission_denied'});allowDealer=true;
 const adjustable=created.items[1];
 const paused=await admin('PATCH','/'+adjustable.id,{revision:0,state:'paused'},{key:'auth_invite_pause',verify:r=>{assert.equal(r.state,'paused');assert.equal(r.revision,1);}});
 await admin('PATCH','/'+adjustable.id,{revision:0,state:'paused'},{key:'auth_invite_pause',verify:r=>assert.deepEqual(r,paused)});
 await admin('PATCH','/'+adjustable.id,{revision:0,state:'active'},{status:409,code:'revision_conflict',verify:r=>assert.equal(r.error.revision,1)});
 await admin('PATCH','/'+adjustable.id,{revision:1,state:'active'},{verify:r=>assert.equal(r.revision,2)});
 await admin('DELETE','/'+adjustable.id,{revision:2},{key:'auth_invite_delete',verify:r=>{assert.equal(r.state,'deleted');assert.equal(r.revision,3);}});
 await admin('DELETE','/'+adjustable.id,{revision:2},{key:'auth_invite_delete',verify:r=>assert.equal(r.state,'deleted')});
 await admin('PATCH','/'+adjustable.id,{revision:3,state:'active'},{status:409,code:'invite_deleted'});
 await admin('GET','?cursor=0',undefined,{status:400,code:'invalid_pagination'});
 const foreign=(await f.db.query("INSERT INTO registration_invites(code,app_id,created_by) VALUES($1,'pa_other','fixture') RETURNING id",[randomBytes(10).toString('hex').toUpperCase()])).rows[0];
 await admin('PATCH','/'+foreign.id,{revision:0,state:'paused'},{status:404,code:'not_found'});
 const foreignAfter=(await f.db.query('SELECT state,revision FROM registration_invites WHERE id=$1',[foreign.id])).rows[0];assert.equal(foreignAfter.state,'active');assert.equal(foreignAfter.revision,0,'Rejected cross-APP write changes no invite state');

 const email='9'+String(randomBytes(4).readUInt32BE()).padStart(10,'0')+'@qq.com',password='Endpoint-Only-Password';
 const emailKey=createHmac('sha256','e'.repeat(64)).update(JSON.stringify(['email',email])).digest('hex');
 await auth('POST','email-code',{email:'wrong@example.test'},{status:400,code:'invalid_email'});
 await auth('POST','email-code',{email},{headers:{Origin:'https://other.invalid'},status:403,code:'origin_not_allowed'});
 await auth('POST','email-code',{email},{verify:r=>{assert.equal(r.accepted,true);assert.equal(r.retry_after,60);assert.equal(r.expires_in,300);assert.equal(deliveries.length,1);assert.match(deliveries[0].code,/^\d{4}$/);}});
 await auth('POST','email-code',{email},{status:429,code:'auth_rate_limited',verify:(r,response)=>{assert.ok(r.error.retry_after>0);assert.equal(response.headers.get('retry-after'),String(r.error.retry_after));assert.equal(deliveries.length,1);}});
 const registration={email,code:deliveries[0].code,password,invitation:created.items[0].code,consent:{terms:true,privacy:true,adult:true,version:config.legalVersion}};
 await auth('POST','register',{...registration,consent:{}},{status:400,code:'consent_required'});
 await auth('POST','register',{...registration,app_id:'caller-selected'},{status:400,code:'unknown_field'});
 await auth('POST','register',{...registration,code:registration.code==='0000'?'9999':'0000'},{status:400,code:'invalid_code',verify:async()=>assert.equal((await f.db.query('SELECT attempts FROM email_challenges WHERE email_key=$1',[emailKey])).rows[0].attempts,1)});
 let cookie;
 const registered=await auth('POST','register',registration,{verify:(r,response)=>{assert.deepEqual(Object.keys(r).sort(),['account_id','csrf_token']);assert.match(r.csrf_token,/^[a-f0-9]{64}$/);const set=response.headers.get('set-cookie');assert.match(set,/Path=\/webapp2\/; HttpOnly; Secure; SameSite=Lax/);assert.ok(!set.includes('Domain='));cookie=set.split(';')[0];assert.equal(allocations.size,1);}});
 let csrf=registered.csrf_token;
 const allocation=[...allocations.values()][0];f.tokens.registered=allocation.issued_sk;
 await auth('GET','session',undefined,{headers:{Cookie:cookie},verify:r=>assert.deepEqual(r,registered)});
 await f.call('GET','/api/v1/me',undefined,{actor:null,headers:{Cookie:cookie},route:'/api/v1/me',verify:r=>assert.equal(r.account_id,registered.account_id)});
 await f.call('POST','/api/v1/library/albums',{name:'Cookie写入无CSRF'},{actor:null,headers:{Cookie:cookie},route:'/api/v1/library/albums',status:403,code:'csrf_required'});
 assert.equal((await f.db.query('SELECT count(*)::int AS n FROM product_albums WHERE account_id=$1',[registered.account_id])).rows[0].n,0,'Rejected CSRF write creates no album');
 await f.call('POST','/api/v1/library/albums',{name:'Cookie实际写入'},{actor:null,headers:{Cookie:cookie,'X-CSRF-Token':csrf},route:'/api/v1/library/albums',verify:r=>assert.equal(r.name,'Cookie实际写入')});
 await auth('POST','appeal',{email,password},{status:403,code:'appeal_unavailable'});
 const stored=(await f.db.query('SELECT password_hash,credential FROM email_accounts WHERE account_id=$1',[registered.account_id])).rows[0];assert.match(stored.password_hash,/^scrypt1\$/);assert.ok(!stored.credential.includes('sk-'));
 // Successful registration replay rotates a browser cookie but reuses the
 // exact upstream identity and does not allocate or consume a second invite.
 const previousCookie=cookie;
 await auth('POST','register',{...registration,invitation:registration.invitation.replaceAll('-','')},{headers:{Cookie:cookie},verify:(r,response)=>{assert.equal(r.account_id,registered.account_id);assert.equal(allocations.size,1);cookie=response.headers.get('set-cookie').split(';')[0];csrf=r.csrf_token;assert.notEqual(cookie,previousCookie);}});
 await auth('GET','session',undefined,{headers:{Cookie:previousCookie},status:401,code:'session_expired'});
 const inviteList=await admin('GET','',undefined,{verify:r=>assert.equal(r.items.find(item=>item.id===created.items[0].id).used_by,registered.account_id)});
 const consumed=inviteList.items.find(item=>item.id===created.items[0].id);await admin('PATCH','/'+consumed.id,{revision:consumed.revision,state:'paused'},{status:409,code:'invite_used'});
 await auth('POST','login',{email,password:'Wrong-Password'},{status:401,code:'invalid_credentials'});
 await auth('POST','login',{email:' '+email.toUpperCase()+' ',password},{headers:{Cookie:cookie},verify:(r,response)=>{assert.equal(r.account_id,registered.account_id);cookie=response.headers.get('set-cookie').split(';')[0];csrf=r.csrf_token;}});
 const beforeExchange=cookie;
 await auth('POST','exchange',{sk:allocation.issued_sk},{headers:{Cookie:cookie},verify:(r,response)=>{assert.equal(r.account_id,registered.account_id);cookie=response.headers.get('set-cookie').split(';')[0];csrf=r.csrf_token;assert.notEqual(cookie,beforeExchange);assert.ok(!JSON.stringify(r).includes('sk-'));}});
 await auth('GET','session',undefined,{headers:{Cookie:beforeExchange},status:401,code:'session_expired'});
 await auth('POST','exchange',{sk:allocation.issued_sk},{headers:{Origin:'https://other.invalid'},status:403,code:'origin_not_allowed'});
 await auth('POST','exchange',{sk:'not-a-valid-key'},{status:401,code:'invalid_api_key'});
 await auth('POST','logout',{}, {headers:{Cookie:cookie},status:403,code:'csrf_required'});
 await auth('POST','logout',{}, {headers:{Cookie:cookie,'X-CSRF-Token':csrf},verify:(r,response)=>{assert.equal(r.logged_out,true);assert.match(response.headers.get('set-cookie'),/Max-Age=0/);}});
 await auth('GET','session',undefined,{headers:{Cookie:cookie},status:401,code:'session_expired'});
 await auth('POST','login',{email,password},{verify:(r,response)=>{assert.equal(r.account_id,registered.account_id);cookie=response.headers.get('set-cookie').split(';')[0];csrf=r.csrf_token;}});
 // Suspension and the appeal are both real HTTP requests. The appeal cookie
 // can create/read a support ticket, but never becomes a normal product login.
 await f.call('PATCH','/admin/v1/product/accounts/'+registered.account_id,{status:'suspended',reason:'HTTP申诉验证',expected_status:'active'},{actor:'root',route:'/admin/v1/product/accounts/:id',verify:r=>assert.equal(r.product_status,'suspended')});
 await auth('POST','login',{email,password},{status:403,code:'account_unavailable'});
 await auth('GET','session',undefined,{headers:{Cookie:cookie},status:401,code:'session_expired'});
 let supportCookie,supportCsrf;
 await auth('POST','appeal',{email,password},{verify:(r,response)=>{assert.equal(r.account_id,registered.account_id);assert.equal(r.support_only,true);supportCookie=response.headers.get('set-cookie').split(';')[0];supportCsrf=r.csrf_token;assert.match(response.headers.get('set-cookie'),/Max-Age=1800/);}});
 await f.call('GET','/api/v1/me',undefined,{actor:null,route:'/api/v1/me',headers:{Cookie:supportCookie},status:403,code:'support_only'});
 const ticket=await f.call('POST','/api/v1/support/tickets',{subject:'请求复核',text:'我希望复核停用状态。'},{actor:null,route:'/api/v1/support/tickets',headers:{Cookie:supportCookie,'X-CSRF-Token':supportCsrf},verify:r=>{assert.equal(r.account_id,registered.account_id);assert.equal(r.status,'open');}});
 await f.call('GET','/api/v1/support/tickets/'+ticket.id,undefined,{actor:null,route:'/api/v1/support/tickets/:id',headers:{Cookie:supportCookie},verify:r=>assert.equal(r.messages[0].text,'我希望复核停用状态。')});
 await auth('POST','logout',{}, {headers:{Cookie:supportCookie,'X-CSRF-Token':supportCsrf},verify:r=>assert.equal(r.logged_out,true)});
 // Delete through the same admin endpoint used by the customer list. A restricted
 // browser session and the underlying SK must both lose access; the support ticket stays.
 await auth('POST','appeal',{email,password},{verify:(_r,response)=>{supportCookie=response.headers.get('set-cookie').split(';')[0];}});
 const accountPath='/admin/v1/product/accounts/'+registered.account_id;
 const accountRoute='/admin/v1/product/accounts/:id';
 const deleteBody={expected_status:'suspended'};
 await f.call('DELETE',accountPath,deleteBody,{actor:null,route:accountRoute,status:401});
 await f.call('DELETE',accountPath,{expected_status:'active'},{actor:'dealer',route:accountRoute,status:409,code:'status_conflict'});
 const deleteOptions={actor:'dealer',route:accountRoute,key:'soft-delete-http-repeat'};
 const removed=await f.call('DELETE',accountPath,deleteBody,deleteOptions);
 assert.deepEqual(removed,{id:registered.account_id,product_status:'deleted'});
 assert.deepEqual(await f.call('DELETE',accountPath,deleteBody,deleteOptions),removed);
 await f.call('GET',accountPath,undefined,{actor:'root',route:accountRoute,status:404,code:'not_found'});
 await auth('POST','login',{email,password},{status:403,code:'account_unavailable',verify:r=>assert.equal(r.error.appeal_available,false)});
 await auth('POST','appeal',{email,password},{status:403,code:'appeal_unavailable'});
 await auth('GET','session',undefined,{headers:{Cookie:supportCookie},status:401,code:'session_expired'});
 await f.call('GET','/api/v1/me',undefined,{actor:'registered',route:'/api/v1/me',status:403,code:'account_unavailable'});
 await f.call('GET','/admin/v1/product/tickets/'+ticket.id,undefined,{actor:'root',route:'/admin/v1/product/tickets/:id',verify:r=>assert.equal(r.messages[0].text,'我希望复核停用状态。')});
 assert.equal((await f.db.query("SELECT count(*)::int AS n FROM product_operations WHERE resource_id=$1 AND action='account_soft_delete'",[registered.account_id])).rows[0].n,1);
 failMail=true;await auth('POST','email-code',{email:'910002@qq.com'},{status:503,code:'email_unavailable',verify:(r,response)=>assert.equal(response.headers.get('retry-after'),'60')});failMail=false;
 const covered=new Set(f.report.filter(row=>row.passed&&row.actualStatus===200).map(row=>row.method+' '+row.route));assert.deepEqual(manifest.filter(row=>!covered.has(row.method+' '+row.path)),[],'all twelve auth/admin-invite endpoint methods have positive verified HTTP cases');
});
