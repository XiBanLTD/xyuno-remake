import test from 'node:test';
import assert from 'node:assert/strict';
import {adminFixture} from '../helpers/admin-operations-fixture.mjs';
/**
 * What `adminHandle` does around the operation itself: the price guard, the audit link lookup, the write envelope (key, lock, replay,
 * fingerprint, audit label and tenant, saved result) and which requests run in a read-only snapshot. The tests call it with the raw
 * method and path as the API passes them in, so they hold whoever decides which operation a path means.
 */
test('price paths need a superadmin for every method, after the operator check and before anything else',async t=>{
 const f=await adminFixture(t);
 for(const who of [f.admin,f.dealer]){
  await assert.rejects(f.call('/prices',{who}),{code:'permission_denied',status:403,message:'仅超级管理员可以管理模型价格。'});
  await assert.rejects(f.call('/prices/anything',{who}),{code:'permission_denied',message:'仅超级管理员可以管理模型价格。'});
  await assert.rejects(f.call('/prices',{method:'POST',who,body:{model:'m'},key:'x'}),{code:'permission_denied',message:'仅超级管理员可以管理模型价格。'});
  // Q13/D3 用户 2026-12-28 授权（T16-2）：价格写入只接受 POST，PATCH 在入口表先于运营权限被拒绝（405）。
  await assert.rejects(f.call('/prices',{method:'PATCH',who,body:{model:'m'},key:'x'}),{code:'method_not_allowed',status:405});
 }
 await assert.rejects(f.call('/prices',{who:{id:'nobody',role:'admin'}}),{code:'tenant_required'});
 await assert.rejects(f.call('/prices',{who:{id:'user',role:'user'}}),{code:'permission_denied'});
 assert.equal((await f.call('/prices',{who:f.root})).currency,'sandbox_microcredits');
 assert.equal(await f.count('SELECT count(*) n FROM product_admin_requests'),0);
 // A tenant operator may still read other paths whose names start the same way.
 assert.equal((await f.call('/overview')).reviews,0);
});
test('the audit link lookup is superadmin only, validates its body, and neither needs a key nor leaves a record',async t=>{
 const f=await adminFixture(t);
 const lookup=(body,who=f.root,extra={})=>f.call('/security-audit-links',{method:'POST',who,body,key:'',...extra});
 await assert.rejects(lookup({bailian_request_ids:['a']},f.dealer),{code:'permission_denied',message:'仅超级管理员可以查询安全审计关联。'});
 await assert.rejects(lookup({bailian_request_ids:['a'],extra:1}),{code:'unknown_field'});
 await assert.rejects(lookup({}),{code:'invalid_request_ids'});
 await assert.rejects(lookup({bailian_request_ids:[]}),{code:'invalid_request_ids'});
 await assert.rejects(lookup({bailian_request_ids:[1]}),{code:'invalid_request_ids'});
 await assert.rejects(lookup({bailian_request_ids:['a\0b']}),{code:'invalid_request_ids'});
 await assert.rejects(lookup({bailian_request_ids:['x'.repeat(513)]}),{code:'invalid_request_ids'});
 await assert.rejects(lookup({bailian_request_ids:Array.from({length:101},(_,i)=>'r'+i)}),{code:'invalid_request_ids'});
 assert.equal(f.snapshots.length,0,'validation fails before a transaction opens');
 assert.deepEqual(await lookup({bailian_request_ids:['unknown']}),{items:[]});
 assert.deepEqual(f.snapshots,[{readOnlySnapshot:true}]);
 assert.deepEqual(await lookup({bailian_request_ids:Array.from({length:100},(_,i)=>'r'+i)}),{items:[]});
 assert.equal(await f.count('SELECT count(*) n FROM product_admin_requests'),0);
 assert.equal(await f.count('SELECT count(*) n FROM product_operations'),0);
 // Other methods on this path are not admitted. Q13/D3 用户 2026-12-28 授权（T13-5）：原来是 404（undefined），现在是 405 并带 Allow。
 await assert.rejects(f.call('/security-audit-links',{method:'PATCH',who:f.root,key:'',body:{}}),{code:'method_not_allowed',status:405,details:{allow:['POST']}});
});
test('a write needs a key before it locks, replays the stored result, and conflicts on any change of method, path, body or role',async t=>{
 const f=await adminFixture(t);
 const policy=(body,options={})=>f.call('/invite-policy',{method:'POST',body,...options});
 for(const key of [null,'',' ','short','a'.repeat(161),'bad key!',12345])
  await assert.rejects(policy({enabled:true},{key}),{code:'idempotency_key_required',status:400});
 assert.equal(await f.count('SELECT count(*) n FROM product_operations'),0);
 const first=await policy({enabled:true,bind_reward:3},{key:'policy-key-1'});
 assert.equal(first.tenant_id,'tenant');
 assert.deepEqual(await policy({enabled:true,bind_reward:3},{key:'policy-key-1'}),JSON.parse(JSON.stringify(first)),'replay returns the stored result');
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action='POST /invite-policy'"),1);
 assert.equal(await f.count('SELECT count(*) n FROM product_admin_requests'),1);
 await assert.rejects(policy({enabled:true,bind_reward:4},{key:'policy-key-1'}),{code:'idempotency_conflict',status:409});
 // Q13/D3 用户 2026-12-28 授权（T16-2）：PATCH 不再是邀请策略的写方法，入口表 405，不会进入幂等判定，也不写幂等记录。
 await assert.rejects(f.call('/invite-policy',{method:'PATCH',body:{enabled:true,bind_reward:3},key:'policy-key-1'}),{code:'method_not_allowed',status:405});
 await assert.rejects(f.call('/invite-policy/records',{method:'POST',body:{enabled:true,bind_reward:3},key:'policy-key-1'}),{code:'idempotency_conflict'});
 // The same key and request from another actor is a new request: keys are per actor.
 const second=await policy({enabled:true,bind_reward:3},{key:'policy-key-1',who:f.dealer});
 assert.equal(second.tenant_id,'tenant');assert.equal(await f.count('SELECT count(*) n FROM product_admin_requests'),2);
 // The fingerprint holds the role: the same actor id as another role is a conflict.
 await assert.rejects(policy({enabled:true,bind_reward:3},{key:'policy-key-1',who:{...f.admin,role:'dealer'}}),{code:'idempotency_conflict'});
 // replayOnly reports the stored result or its absence and never executes.
 assert.deepEqual(await policy({enabled:true,bind_reward:3},{key:'policy-key-1',replayOnly:true}),{found:true,result:JSON.parse(JSON.stringify(first))});
 assert.deepEqual(await policy({enabled:true,bind_reward:3},{key:'policy-key-2',replayOnly:true}),{found:false});
 assert.equal(await f.count('SELECT count(*) n FROM product_admin_requests'),2);
 await assert.rejects(policy({enabled:true,bind_reward:4},{key:'policy-key-1',replayOnly:true}),{code:'idempotency_conflict'});
});
test('the audit record names the method and path, takes the operator tenant or *, and is skipped where the operation writes its own',async t=>{
 const f=await adminFixture(t);
 const audit=async action=>(await f.db.query('SELECT actor_id,tenant_id,resource_id FROM product_operations WHERE action=$1',[action])).rows;
 await f.call('/invite-policy',{method:'POST',body:{enabled:true},key:'audit-key-a'});
 assert.deepEqual(await audit('POST /invite-policy'),[{actor_id:'operator',tenant_id:'tenant',resource_id:''}]);
 await f.call('/invite-policy',{method:'POST',who:f.root,body:{tenant_id:'t2',enabled:true},key:'audit-key-b'});
 assert.deepEqual((await audit('POST /invite-policy')).filter(r=>r.actor_id==='root'),[{actor_id:'root',tenant_id:'*',resource_id:''}]);
 // A superadmin's cdk record takes the tenant the code was created for.
 const cdk=await f.call('/cdk',{method:'POST',who:f.root,body:{amount:1,tenant_id:'t2'},key:'audit-key-c'});
 assert.deepEqual(await audit('POST /cdk'),[{actor_id:'root',tenant_id:'t2',resource_id:cdk.id}]);
 await f.call('/cdk',{method:'POST',who:f.admin,body:{amount:1},key:'audit-key-d'});
 assert.deepEqual((await audit('POST /cdk')).map(r=>r.tenant_id),['t2','tenant']);
 await f.call('/cdk/'+cdk.id+'/revoke',{method:'POST',who:f.root,key:'audit-key-e'});
 assert.deepEqual((await audit('POST /cdk/'+cdk.id+'/revoke')).map(r=>r.tenant_id),['t2']);
 // Publication takedown and account writes record themselves; the envelope adds nothing.
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('author','tenant','author','{}')");
 await f.db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('work','author','character','原稿','{}')");
 await f.db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status) VALUES('pub','author','work','character','原稿','{}','public','approved')");
 await f.call('/publications/pub/takedown',{method:'POST',body:{revision:0,reason:'原因'},key:'audit-key-f'});
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action LIKE 'POST /publications/%'"),1);
 assert.equal((await f.one("SELECT details FROM product_operations WHERE action='POST /publications/pub/takedown'")).details.reason,'原因');
 const patched=await f.call('/accounts/author',{method:'PATCH',who:f.root,body:{status:'suspended',expected_status:'active',reason:'测试'},key:'audit-key-g'}).catch(error=>error);
 assert.ok(!(patched instanceof Error),String(patched));
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action='PATCH /accounts/author'"),0);
 // A write that fails leaves no audit row and no stored result.
 await assert.rejects(f.call('/reviews/missing/decision',{method:'POST',body:{status:'approved'},key:'audit-key-h'}),{code:'not_found'});
 assert.equal(await f.count("SELECT count(*) n FROM product_admin_requests WHERE request_id='audit-key-h'"),0);
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action='POST /reviews/missing/decision'"),0);
});
test('a superadmin reading another tenant dashboard is audited, other dashboard reads are not',async t=>{
 const f=await adminFixture(t);
 const crossTenant=async()=>(await f.db.query("SELECT action,actor_id,tenant_id,resource_id,details FROM product_operations WHERE action LIKE 'GET /dashboard%' ORDER BY action")).rows;
 await f.call('/dashboard',{who:f.root});
 await f.call('/dashboard',{who:f.admin,query:'tenant_id=other'}).catch(()=>{});
 assert.deepEqual(await crossTenant(),[]);
 await f.call('/dashboard/settings',{who:f.root,query:'tenant_id=other'});
 assert.deepEqual(await crossTenant(),[{action:'GET /dashboard/settings',actor_id:'root',tenant_id:'other',resource_id:'other',details:{cross_tenant:true}}]);
 await f.call('/dashboard',{who:f.root,query:'tenant_id=other'});
 assert.deepEqual((await crossTenant()).map(r=>[r.action,r.tenant_id,r.details]),[['GET /dashboard','other',{cross_tenant:true}],['GET /dashboard/settings','other',{cross_tenant:true}]]);
 await f.call('/overview',{who:f.root,query:'tenant_id=other'});
 assert.equal((await crossTenant()).length,2);
 assert.equal(await f.count("SELECT count(*) n FROM product_operations WHERE action LIKE 'GET %'"),2,'no audit for reads outside the dashboard');
 assert.equal(await f.count('SELECT count(*) n FROM product_admin_requests'),0,'reads store no result');
});
test('only statistics, a paged account list and size-sorted work lists run in a read-only snapshot',async t=>{
 const f=await adminFixture(t);
 const mode=async(path,query='',who=f.root)=>{const before=f.snapshots.length;await f.call(path,{query,who}).catch(()=>{});assert.equal(f.snapshots.length,before+1,path+'?'+query);return f.snapshots.at(-1).readOnlySnapshot;};
 for(const path of ['/data-statistics/overview','/data-statistics/users','/data-statistics/trends','/model-usage/summary']) assert.equal(await mode(path),true,path);
 await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a1','tenant','a1','{}')");
 assert.equal(await mode('/accounts/a1/data-statistics'),true);
 assert.equal(await mode('/accounts','page=1'),true);
 assert.equal(await mode('/accounts'),false);
 assert.equal(await mode('/accounts','cursor=x'),false);
 assert.equal(await mode('/accounts/a1'),false);
 for(const sort of ['total_known_bytes:desc','referenced_asset_bytes:asc']){
  assert.equal(await mode('/reviews','sort='+sort),true,sort);
  assert.equal(await mode('/publications','sort='+sort),true,sort);
 }
 assert.equal(await mode('/reviews','sort=created_at:desc'),false);
 assert.equal(await mode('/publications'),false);
 assert.equal(await mode('/reviews/r1','sort=total_known_bytes:desc'),false);
 assert.equal(await mode('/creators','sort=total_known_bytes:desc'),false);
 assert.equal(await mode('/overview'),false);
 assert.equal(await mode('/model-usage'),false);
 assert.equal(await mode('/catalog'),false);
 assert.equal(await mode('/invite-policy/records'),false);
 // Writes and the credit grant receipt never use the snapshot.
 const before=f.snapshots.length;
 await f.call('/invite-policy',{method:'POST',body:{enabled:true},key:'snapshot-key-1'});
 await f.call('/accounts/a1/credit-grants/op1').catch(()=>{});
 assert.deepEqual(f.snapshots.slice(before).map(o=>o.readOnlySnapshot),[false,false]);
});
