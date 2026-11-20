import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

/** Runs only against a disposable full-data fixture, never accepts a database URL. */
export async function storedRecordConcurrency(t,f){
 assert.equal(f.databaseFixture?.mode,'restored-full-data');
 const selected=(await f.db.query(`SELECT w.id,w.account_id,a.tenant_id,a.upstream_user_id
  FROM personal_works w JOIN accounts a ON a.id=w.account_id
  WHERE a.product_status='active' AND w.kind='character'
    AND a.tenant_id NOT IN ('tenant-a','tenant-b')
  ORDER BY w.id LIMIT 1`)).rows[0];
 assert.ok(selected,'The restored database must contain an existing active owner and character work');
 const token='stored-write-'+randomUUID(),readonly='stored-read-'+randomUUID();
 const identity={tenant_id:selected.tenant_id,user_id:selected.upstream_user_id,application_id:'app-fixture',token_id:'stored-key-'+randomUUID()};
 f.identities.set(token,{...identity,scopes:['history:read','history:write','chat:text','chat:voice']});
 f.identities.set(readonly,{...identity,token_id:'stored-read-key-'+randomUUID(),scopes:['history:read']});
 const owner=await f.call('GET','/api/v1/me',undefined,{actor:token,route:'/api/v1/me',verify:r=>assert(r.account_id===selected.account_id,'Stored owner remains the same account')});
 const workPath='/api/v1/works/'+selected.id;
 const workRow=()=>f.db.query('SELECT revision,md5(row_to_json(w)::text) AS digest FROM personal_works w WHERE id=$1',[selected.id]).then(r=>r.rows[0]);
 const refDigest=()=>f.db.query("SELECT md5(COALESCE(string_agg(row_to_json(r)::text,'' ORDER BY asset_id,kind,resource_id),'')) AS digest FROM asset_references r WHERE account_id=$1 AND resource_id=$2",[selected.account_id,selected.id]).then(r=>r.rows[0].digest);
 await t.test('stored work: readonly and foreign tenant writes are denied without changing its row or grants',async()=>{
  const before=await workRow(),grants=await refDigest();
  await f.call('PATCH',workPath,{revision:before.revision,name:'Denied read-only write'},{actor:readonly,route:'/api/v1/works/:id',status:403,code:'permission_denied'});
  await f.call('PATCH',workPath,{revision:before.revision,name:'Denied foreign-tenant write'},{actor:'carol',route:'/api/v1/works/:id',status:404,code:'not_found'});
  assert.equal((await workRow()).digest,before.digest,'Denied writes leave the original stored row unchanged');assert.equal(await refDigest(),grants,'Denied writes leave grants unchanged');
 });
 await t.test('stored work: twelve concurrent real-row updates commit one revision and preserve replay',async()=>{
  const before=await workRow(),keys=Array.from({length:12},()=>randomUUID());
  const attempts=await Promise.all(keys.map(async(key,index)=>{
   const body={revision:before.revision,name:'Stored work concurrent winner '+index};
   const response=await fetch(f.base+workPath,{method:'PATCH',headers:{Authorization:'Bearer '+token,Origin:f.base,'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)});
   const result=await response.json();
   const passed=response.status===200?result.revision===before.revision+1:response.status===409&&result.error?.code==='revision_conflict';
   f.record({method:'PATCH',route:'/api/v1/works/:id',actor:'stored-owner',expectedStatuses:[200,409],actualStatus:response.status,passed,assertions:['real stored row revision arbitration','one winner; every loser is revision_conflict']});
   assert(passed,'Stored-row concurrent request must be a winner or revision conflict');return{status:response.status,result,key,body};
  }));
  const winners=attempts.filter(x=>x.status===200);assert.equal(winners.length,1);assert.equal(attempts.filter(x=>x.status===409).length,11);
  const winner=winners[0];assert.equal((await workRow()).revision,before.revision+1);
  const after=await workRow();await f.call('PATCH',workPath,winner.body,{actor:token,key:winner.key,route:'/api/v1/works/:id',verify:r=>assert(r.revision===winner.result.revision&&r.name===winner.result.name,'Stored row replay returns committed winner')});
  assert.equal((await workRow()).digest,after.digest,'Replay must not update the stored row again');
  const rows=(await f.db.query('SELECT key FROM idempotency WHERE account_id=$1 AND key=ANY($2::text[])',[owner.account_id,keys])).rows;
  assert.equal(rows.length,1,'Only successful transaction records its idempotency result');assert.equal(rows[0].key,winner.key);
 });
 await t.test('stored conversation: invalid policy rolls back the preceding applied-state write',async()=>{
  const conversation=(await f.db.query(`SELECT c.id,c.revision,c.account_id,a.tenant_id,a.upstream_user_id
   FROM conversations c JOIN personal_works w ON w.id=c.work_id AND w.account_id=c.account_id
   JOIN accounts a ON a.id=c.account_id JOIN conversation_states s ON s.conversation_id=c.id
   WHERE a.product_status='active' AND w.kind='character' AND a.tenant_id NOT IN ('tenant-a','tenant-b')
   ORDER BY c.id LIMIT 1`)).rows[0];
  assert.ok(conversation,'A restored conversation must retain an owned source work and state');
  const actor='stored-conversation-'+randomUUID();f.identities.set(actor,{tenant_id:conversation.tenant_id,user_id:conversation.upstream_user_id,application_id:'app-fixture',token_id:'stored-conversation-key-'+randomUUID(),scopes:['history:read','history:write','chat:text','chat:voice']});
  const path='/api/v1/conversations/'+conversation.id;
  const state=()=>f.db.query('SELECT md5(row_to_json(s)::text) AS digest,revision FROM conversation_states s WHERE conversation_id=$1',[conversation.id]).then(r=>r.rows[0]);
  const conv=()=>f.db.query('SELECT md5(row_to_json(c)::text) AS digest,revision FROM conversations c WHERE id=$1',[conversation.id]).then(r=>r.rows[0]);
  const beforeState=await state(),before=await conv(),key=randomUUID();
  await f.call('PATCH',path,{revision:before.revision,apply_work:true,context_policy:{maxInput:0}},{actor,key,route:'/api/v1/conversations/:id',status:400,code:'invalid_context_policy'});
  assert.equal((await state()).digest,beforeState.digest,'Applied state data and revision must roll back');assert.equal((await conv()).digest,before.digest,'Conversation settings must roll back');
  assert.equal((await f.db.query('SELECT 1 FROM idempotency WHERE account_id=$1 AND key=$2',[conversation.account_id,key])).rowCount,0,'Failed transaction must not persist idempotency success');
  await f.call('PATCH',path,{revision:before.revision,title:'Stored conversation controlled update'},{actor,route:'/api/v1/conversations/:id',verify:r=>assert.equal(r.revision,before.revision+1)});
  const committed=await conv();
  await f.call('PATCH',path,{revision:before.revision,title:'Stale stored update'},{actor,route:'/api/v1/conversations/:id',status:409,code:'revision_conflict'});
  await f.call('DELETE',path,{revision:committed.revision},{actor:'carol',route:'/api/v1/conversations/:id',status:404,code:'not_found'});
  assert.equal((await conv()).digest,committed.digest,'Stale and foreign writes leave committed state intact');
 });
}
