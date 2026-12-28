import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {PgProductCoreUnitOfWork,PgProductCoreRepository} from '../../src/data/repositories/product-core.js';
import {InvitationsController} from '../../src/api/auth/invitations.js';
import {InvitationsService} from '../../src/business/auth/invitations.js';
import {PgEmailUnit} from '../../src/data/repositories/email.js';
import {PgInvitationsUnit} from '../../src/data/repositories/invitations.js';
import {ProductCore} from '../../src/business/product/core.js';
import {adminOperationMethods} from '../../src/runtime/product-operations-admin.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';

test('operator migration retains moderation locks, scoped reads, idempotency and transactional credits',async t=>{
 const pg=process.env.XYUNO_TEST_LOCAL_PG==='1'?await localCaseDatabase():temporaryPostgres(),db=new Database(pg.config,'admin_migration');t.after(async()=>{await db.close();await pg.close();});await db.migrate();
 const core=new ProductCore(new PgProductCoreUnitOfWork(db),'admin_migration_events');await core.migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('author','tenant','author','{}'),('outsider','other','outsider','{}')");
 await db.query("INSERT INTO personal_works(id,account_id,kind,name,content) VALUES('work','author','character','原稿','{}')");
 await db.query('CREATE TABLE test_credits(operation text PRIMARY KEY,account text,amount bigint)');
 const actor={id:'operator',role:'admin',tenant_id:'tenant'},other={id:'other-operator',role:'admin',tenant_id:'other'};
 let failEvent=false,prices=0;
 const billing={schema:'test_billing',async credit(a,{client,operationId,amount}){await client.query('INSERT INTO test_credits VALUES($1,$2,$3)',[operationId,a.id,amount]);},async setPrice(model,price){prices++;return{model,...price};},async prices(){return{items:[]};}};
 const host={...adminOperationMethods,db,requireBilling:async()=>billing,capabilities:()=>({sandbox:true}),event:async(c,...args)=>{if(failEvent)throw new Error('event failed');return core.event(new PgProductCoreRepository(c),...args);},invitePolicy:async(_c,tenant)=>({tenant}),works:{assets:{storage:{sign:async key=>'signed:'+key},references:async()=>{}}}};
 let request=0;
 const call=(path,{method='GET',body={},who=actor,key='admin-key-'+(++request),query=''}={})=>host.adminHandle({actor:who,method,path:'/admin/v1/product'+path,url:new URL('http://local'+path+'?'+query),body,requestId:key});
 const publication=async(id,review)=>{await db.query("INSERT INTO shared_works(id,account_id,source_work_id,kind,name,content,visibility,moderation_status) VALUES($1,'author','work','character','原稿','{}','private','pending')",[id]);await db.query("INSERT INTO product_reviews(id,account_id,work_id,publication_id,source_revision,snapshot,requested_visibility) VALUES($1,'author','work',$2,1,$3,'public')",[review,id,JSON.stringify({kind:'character',name:'审核稿',content:{introduction:'简介'}})]);};
 await t.test('route matching, operator validation and tenant scoped lists remain separate',async()=>{
  assert.equal(await call('/not-supported'),undefined);
  await assert.rejects(call('/overview',{who:{id:'reader',role:'user'}}),{code:'permission_denied',status:403});
  await assert.rejects(call('/overview',{who:{id:'operator',role:'admin'}}),{code:'tenant_required'});
  await publication('pub','review');
  assert.equal((await call('/reviews')).items.length,1);assert.equal((await call('/reviews',{who:other})).items.length,0);
  await assert.rejects(call('/reviews/review',{who:other}),{code:'not_found'});
  assert.equal((await call('/overview')).reviews,1);
 });
 await t.test('review approval publishes immutable snapshot once and replays original result',async()=>{
  const body={status:'approved',age_rating:'general'};
  const approved=await call('/reviews/review/decision',{method:'POST',body,key:'review-approve-key'});assert.equal(approved.status,'approved');assert.ok(approved.decided_at instanceof Date);
  const replay=await call('/reviews/review/decision',{method:'POST',body,key:'review-approve-key'});assert.equal(replay.id,approved.id);
  await assert.rejects(call('/reviews/review/decision',{method:'POST',body:{status:'rejected'},key:'review-approve-key'}),{code:'idempotency_conflict'});
  assert.equal((await db.query("SELECT name,visibility FROM shared_works WHERE id='pub'")).rows[0].name,'审核稿');
  assert.equal((await db.query("SELECT count(*)::int n FROM product_events WHERE kind='work_reviewed'")).rows[0].n,1);
 });
 await t.test('review previews sign only snapshot assets with matching publication references',async()=>{
  const approvedAsset='asset_11111111-1111-1111-1111-111111111111',foreignAsset='asset_22222222-2222-2222-2222-222222222222';
  await db.query("INSERT INTO assets(id,account_id,object_key,status,width,height,bytes) VALUES($1,'author','approved-preview','ready',10,20,32),($2,'author','unreferenced-preview','ready',10,20,32)",[approvedAsset,foreignAsset]);
  await db.query("INSERT INTO asset_references(asset_id,account_id,kind,resource_id) VALUES($1,'author','publication','review')",[approvedAsset]);
  await db.query("UPDATE product_reviews SET snapshot=jsonb_set(snapshot,'{content}',$1::jsonb) WHERE id='review'",[JSON.stringify({introduction:'简介😀',imageId:approvedAsset,artwork:{avatar:{imageId:approvedAsset}},backgroundImageId:foreignAsset,
    presentation:{version:2,showcase:'<img src="https://images.example/test.webp">'},cover:'https://images.example/test.webp'})]);
  const review=await call('/reviews/review'), measured=review.size_summary;
  const {rows:[snapshot]}=await db.query("SELECT snapshot::text AS value FROM product_reviews WHERE id='review'");
  assert.equal(measured.structured_bytes,String(Buffer.byteLength(snapshot.value)));
  assert.equal(measured.referenced_asset_bytes,'32');assert.equal(measured.unknown_asset_count,2);
  assert.equal(measured.total_known_bytes,String(Buffer.byteLength(snapshot.value)+32));assert.equal(measured.completeness,'partial');
  assert.equal((await call('/reviews')).size_summary.referenced_asset_bytes,'32');
  const published=(await call('/publications/pub')).size_summary;assert.equal(published.source,'publication');
  assert.equal(published.distinct_asset_count,0);assert.notEqual(published.structured_bytes,measured.structured_bytes);
  // Two different stored publications can legitimately reference one ready object.
  await db.query(`INSERT INTO shared_works(id,account_id,kind,name,content,visibility,moderation_status)
    SELECT key,'author','character','共用封面😀',jsonb_build_object('imageId',$1::text),'public','approved'
    FROM unnest(ARRAY['size-a','size-b']) key`,[approvedAsset]);
  await db.query("INSERT INTO asset_references SELECT $1,'author','publication',key FROM unnest(ARRAY['size-a','size-b']) key",[approvedAsset]);
  const shared=await call('/publications',{query:'q='+encodeURIComponent('共用封面')});
  assert.deepEqual(shared.items.map(p=>p.size_summary.referenced_asset_bytes),['32','32']);
  assert.equal(shared.size_summary.referenced_asset_bytes,'32');assert.equal(shared.size_summary.item_count,2);
  assert.equal((await call('/publications',{query:'q='+encodeURIComponent('共用封面')+'&limit=1'})).size_summary.item_count,1);
  const previews=review.review_assets;assert.deepEqual(Object.keys(previews),[approvedAsset]);assert.equal(previews[approvedAsset].url,'signed:approved-preview');
  host.works.assets.storage.sign=async()=>{throw new Error('missing storage object');};assert.deepEqual((await call('/reviews/review')).review_assets,{});host.works.assets.storage.sign=async key=>'signed:'+key;
 });
 await t.test('withdrawal cancels pending review and prevents subsequent approval',async()=>{
  await publication('take-pub','take-review');
  const result=await call('/publications/take-pub/takedown',{method:'POST',body:{revision:0,reason:'审核下架'}});
  assert.deepEqual(result.cancelled_review_ids,['take-review']);assert.equal(result.moderation_status,'taken_down');
  await assert.rejects(call('/reviews/take-review/decision',{method:'POST',body:{status:'approved'}}),{code:'already_decided'});
  assert.equal((await call('/publications',{query:'status=withdrawn'})).items[0].reason,'审核下架');
 });
 await t.test('concurrent approval and takedown preserve publication to review lock order',async()=>{
  await publication('race-pub','race-review');
  const outcomes=await Promise.allSettled([
   db.transaction(c=>host.decideReview(c,actor,'race-review',{status:'approved'})),
   db.transaction(c=>host.takedownPublication(c,actor,'race-pub','并发下架')),
  ]);
  assert.equal(outcomes[1].status,'fulfilled');if(outcomes[0].status==='rejected')assert.equal(outcomes[0].reason.code,'already_decided');
  const row=(await db.query("SELECT visibility,moderation_status FROM shared_works WHERE id='race-pub'")).rows[0];assert.deepEqual(row,{visibility:'private',moderation_status:'taken_down'});
 });
 await t.test('ticket cursor preserves microsecond tuple after read state changes',async()=>{
  await db.query("INSERT INTO product_tickets(id,account_id,subject,created_at) VALUES('ticket-a','author','a','2026-01-01 00:00:00.000001Z'),('ticket-b','author','b','2026-01-01 00:00:00.000002Z')");
  const first=await call('/tickets',{query:'limit=1'});assert.equal(first.items[0].id,'ticket-a');assert.ok(first.items[0].created_at instanceof Date);
  const tuple=JSON.parse(Buffer.from(first.next_cursor,'base64url'));assert.equal(tuple[1],'2026-01-01T00:00:00.000001Z');
  assert.equal((await call('/tickets/ticket-a')).is_read,true);
  const next=await call('/tickets',{query:'limit=1&cursor='+first.next_cursor});assert.equal(next.items[0].id,'ticket-b');
  await assert.rejects(call('/tickets',{query:'cursor=bad'}),{code:'invalid_pagination'});
  await call('/tickets/ticket-b/messages',{method:'POST',body:{text:'答复'}});assert.equal((await call('/tickets/ticket-b')).messages[0].text,'答复');
 });
 await t.test('withdrawal refund, event and admin receipt roll back together then credit once',async()=>{
  await db.query("INSERT INTO product_withdrawals(id,account_id,amount) VALUES('withdrawal','author',23)");failEvent=true;
  await assert.rejects(call('/withdrawals/withdrawal/decision',{method:'POST',body:{status:'rejected'},key:'withdraw-reject-key'}),/event failed/);failEvent=false;
  assert.equal((await db.query('SELECT * FROM test_credits')).rows.length,0);assert.equal((await db.query("SELECT status FROM product_withdrawals WHERE id='withdrawal'")).rows[0].status,'pending');
  await call('/withdrawals/withdrawal/decision',{method:'POST',body:{status:'rejected'},key:'withdraw-reject-key'});await call('/withdrawals/withdrawal/decision',{method:'POST',body:{status:'rejected'},key:'withdraw-reject-key'});
  assert.equal((await db.query('SELECT * FROM test_credits')).rows.length,1);
 });
 await t.test('earning settlement retains paid order guard, availability and replay',async()=>{
  await db.query("INSERT INTO product_orders(id,account_id,product_id,snapshot,status) VALUES('paid','author','product','{}','paid'),('refund','author','product','{}','refunded')");
  await db.query("INSERT INTO product_earnings(id,account_id,order_id,amount,available_at) VALUES('earning','author','paid',12,now()-interval '8 days'),('refunded-earning','author','refund',12,now()-interval '8 days')");
  await assert.rejects(call('/earnings/refunded-earning/settle',{method:'POST'}),{code:'invalid_order_state'});
  const done=await call('/earnings/earning/settle',{method:'POST'});assert.equal(done.status,'settled');assert.ok(done.settled_at instanceof Date);
  assert.equal((await call('/earnings/earning/settle',{method:'POST'})).replay,true);
 });
 await t.test('model price mutations require superadmin and sandbox codes retain their contract',async()=>{
  const pricing={model:'model',price:12};
  await assert.rejects(call('/prices',{method:'POST',body:pricing,who:{id:'dealer',role:'dealer',tenant_id:'tenant'}}),{code:'permission_denied',status:403});
  assert.equal(prices,0);
  await call('/prices',{method:'POST',body:pricing,who:{id:'root',role:'superadmin'}});
  assert.equal(prices,1);
  await assert.rejects(call('/invite-policy',{method:'POST',body:{tenant_id:'other'}}),{code:'permission_denied'});
  const policy=await call('/invite-policy',{method:'POST',body:{enabled:true,bind_reward:2}});assert.equal(policy.tenant_id,'tenant');
  const code=await call('/cdk',{method:'POST',body:{amount:1}});assert.equal(code.mode,'sandbox');assert.match(code.code,/^[a-f0-9]{36}$/);
 });
 await t.test('policy records use stored scopes, atomic creation and scoped invitation pagination', async () => {
  const root = {id:'super', role:'superadmin'};
  const path = '/invite-policy/records';
  const create = (body, options = {}) => call(path, {method:'POST', who:root, body, ...options});
  await call('/invite-policy', {method:'POST', who:root, body:{tenant_id:'*', enabled:true}});
  assert.deepEqual((await call(path, {who:other})).items.map(r=>r.tenant_id), ['*']);
  const body = {tenant_id:'other', enabled:false, bind_reward:7};
  await create(body, {who:other, key:'create-other-policy'});
  assert.equal((await create(body, {who:other, key:'create-other-policy'})).revision, 1);
  await assert.rejects(create({...body, bind_reward:8}), {code:'invite_policy_exists'});
  await assert.rejects(create(body, {who:actor}), {code:'permission_denied'});
  assert.deepEqual((await call(path, {who:other})).items.map(r=>[r.tenant_id,r.bind_reward]), [['other','7']]);
  const first = await call(path, {who:root, query:'limit=1'});
  assert.equal(first.items[0].tenant_id,'*');
  assert.equal(first.total, 3);
  assert.equal((await call(path, {who:other})).total, 1);
  assert.deepEqual((await call(path, {who:root, query:'cursor='+first.next_cursor})).items.map(r=>r.tenant_id), ['other','tenant']);
  await new PgEmailUnit(db).migrate();
  const ctrl = new InvitationsController(new InvitationsService(new PgInvitationsUnit(db), 'test-app'));
  const list = (policy, cursor='', filters={}) => ctrl.handle({actor:{...actor, registration_app_id:'test-app'}, method:'GET',
   path:'/admin/v1/product/registration-invites', url:new URL('http://local/?'+new URLSearchParams({policy_tenant_id:policy, cursor, ...filters}))});
  await db.query("INSERT INTO registration_invites(code, app_id, created_by, policy_tenant_id) SELECT 'C'||i,'test-app','operator','tenant' FROM generate_series(1,51) i");
  await db.query("INSERT INTO registration_invites(code, app_id, created_by, policy_tenant_id) VALUES('GLOBAL','test-app','operator','*'),('LEGACY','test-app','operator',NULL),('FOREIGN','test-app','operator','other'),('APP','other-app','operator','tenant')");
  const codes = await list('tenant');
  assert.equal(codes.items.length, 50);
  assert.equal(codes.total, 51);
  const small = await list('tenant', '', {limit:'10'});
  const second = await list('tenant', small.next_cursor, {limit:'10'});
  assert.equal(second.total, 51);
  assert.deepEqual([...small.items, ...second.items], codes.items.slice(0,20));
  await assert.rejects(list('tenant', '', {limit:'101'}), {code:'invalid_pagination'});
  assert.ok(codes.items.every(c=>c.policy_tenant_id === 'tenant' && c.code !== 'APP'));
  assert.equal((await list('tenant', codes.next_cursor)).items.length, 1);
  assert.deepEqual((await list('*')).items.map(c=>c.policy_tenant_id), ['*']);
  await db.query("UPDATE registration_invites SET code='1234ABCD',share_text='折扣 20%_OFF',used_by='author',used_at=now() WHERE code='C1'");
  for (const q of ['1234-abcd', '%_off', 'AUTHOR']) {
   const match = await list('tenant', '', {q, status:'used'});
   assert.deepEqual(match.items.map(c=>c.code), ['1234-ABCD']);
   assert.equal(match.next_cursor, '');
   assert.equal(match.total, 1);
  }
  assert.equal((await list('tenant', '', {q:'author', status:'active'})).items.length, 0);
  assert.equal((await list('tenant', '', {q:'APP'})).items.length, 0);
  await db.query("UPDATE registration_invites SET state='deleted' WHERE code='1234ABCD'");
  assert.equal((await list('tenant', '', {status:'used'})).items.length, 0);
  assert.equal((await list('tenant', '', {status:'deleted'})).items.length, 1);
  await assert.rejects(list('tenant', '', {status:'unknown'}), {code:'invalid_state'});
  await assert.rejects(list('other'), {code:'permission_denied'});
 });
});
