import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fixture } from '../helpers/email-fixture.mjs';
import { createEmail } from '../../src/runtime/email.js';
import { migrateComponent } from '../../src/data/migrations/runner.js';
import { BusinessError } from '../../src/business/rules.js';

const dealer={id:'op',role:'dealer',tenant_id:'fixture'};
function isolatedPlatform(){
  const devices=new Map(),ops=new Map(),writes=[];
  const key=()=>{const key_id=randomBytes(12).toString('hex');return {key_id,issued_sk:'sk-'+key_id+'.'+randomBytes(32).toString('hex')};};
  let lose=false;
  return {devices,ops,writes,key,lose(){lose=true;},port:{
    async inspect(a){const x=devices.get(a.upstream_user_id);return {applications:[{id:'app-a',name:'A'}],binding:x?{device_id:x.device_id,key_id:x.key_id,app_id:x.app_id}:null};},
    async apply(i){
      writes.push(i);
      let delivery=ops.get(i.operation_id);
      if(!delivery){
        const previous=devices.get(i.device_id);
        if(i.action==='reset'&&previous?.key_id!==i.key_id)throw new BusinessError('conflict','sk_operation_rejected','fixture');
        delivery={...key(),app_id:i.app_id,tenant_id:i.tenant_id,device_id:i.device_id??'dev_'+randomUUID()};
        devices.set(delivery.device_id,delivery); ops.set(i.operation_id,delivery);
      }
      if(lose){lose=false;throw new BusinessError('unavailable','sk_operation_pending','fixture-lost-response');}
      return delivery;
    },
    async receipt(i){const r=ops.get(i.operation_id);if(!r)return null;if(devices.get(r.device_id)?.key_id!==r.key_id)
      throw new BusinessError('conflict','sk_operation_superseded','fixture');return r;}
  }};
}
test('client account access issuance and recovery across local email, original devices and SK-only customers',async t=>{
  const f=await fixture(t);
  await f.db.transaction(c=>migrateComponent(c,'sessions',f.schema));
  const platform=isolatedPlatform();
  const appIdChecks=[];
  const auth=createEmail(f.db,f.credential,{...f.config,accountSkPlatform:platform.port,
    rotateSk:async i=>{appIdChecks.push(i.app_id);return platform.port.apply({...i,app_id:i.app_id,action:'reset'});}});
  const create=await auth.createCustomer({actor:dealer,body:{name:'test',email:'local@example.com',password:'test-local-password',is_beta:false},requestId:randomUUID()});
  const accountId=create.id;
  const handle=(id,method,actor=dealer,body={},requestId)=>auth.accountSk({actor,method,body,requestId},id);
  assert.equal((await handle(accountId,'GET')).state,'unbound');
  await assert.rejects(handle(accountId,'GET',{...dealer,tenant_id:'other'}),{code:'not_found'});
  await assert.rejects(handle(accountId,'GET',{...dealer,role:'admin',permissions:['product.account.suspend']}),{code:'permission_denied'});
  assert.equal((await handle(accountId,'GET',{...dealer,role:'admin',permissions:['product.account.sk.manage']})).can_issue,true);
  const id=randomUUID(),issue={action:'issue',app_id:'app-a'};
  await assert.rejects(handle(accountId,'POST',dealer,{...issue,device_id:'untrusted'},id),{code:'unknown_field'});
  await assert.rejects(handle(accountId,'POST',dealer,{...issue,app_id:'unavailable'},id),{code:'invalid_app'});
  assert.equal(platform.writes.length,0);
  platform.lose();
  await assert.rejects(handle(accountId,'POST',dealer,issue,id),{code:'sk_operation_pending'});
  assert.equal((await handle(accountId,'GET')).pending.operation_id,id);
  assert.equal((await handle(accountId,'GET',{...dealer,id:'other'})).pending,null);
  await assert.rejects(handle(accountId,'POST',{...dealer,id:'other'},issue,id),{code:'idempotency_conflict'});
  const login=await auth.login({email:'local@example.com',password:'test-local-password'},'local');
  assert.equal(login.account_id,accountId);
  assert.equal(platform.writes.length,1,'password login only reads the confirmed original receipt');
  const issued=await handle(accountId,'POST',dealer,issue,id);
  assert.equal(issued.issued_sk,login.issued_sk);
  assert.equal((await handle(accountId,'GET')).state,'bound');
  const rotated=await handle(accountId,'POST',dealer,{action:'reset'},randomUUID());
  assert.equal(rotated.device_id,issued.device_id);
  assert.notEqual(rotated.issued_sk,issued.issued_sk);
  await assert.rejects(handle(accountId,'POST',dealer,issue,id),{code:'sk_operation_superseded'});
  const sessionsId=randomBytes(32).toString('hex');
  await f.db.query("INSERT INTO browser_sessions(digest,account_id,credential,idle_until,expires_at) VALUES($1,$2,$3,now()+interval '1 day',now()+interval '2 days')",[sessionsId,accountId,f.credential.seal(rotated.issued_sk)]);
  await auth.rotateSk(accountId,sessionsId,randomUUID());
  assert.deepEqual(appIdChecks,['app-a']);
  const skOnly='legacy-user', old={...platform.key(),app_id:'app-a',tenant_id:'fixture',device_id:'existing-device'};
  await f.db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,xiaohongshu_id) VALUES($1,$2,$3,'test_red')",[skOnly,old.tenant_id,old.device_id]);
  platform.devices.set(old.device_id,old);
  const reset=await handle(skOnly,'POST',dealer,{action:'reset'},randomUUID());
  assert.equal(reset.device_id,old.device_id);
  assert.equal((await f.db.query('SELECT account_id FROM account_tokens WHERE digest=$1',[createHash('sha256').update(reset.issued_sk).digest('hex')])).rows[0].account_id,skOnly);
  assert.equal((await f.db.query('SELECT * FROM email_accounts WHERE account_id=$1',[skOnly])).rows.length,0);
  const log=JSON.stringify((await f.db.query("SELECT row_to_json(o) v FROM admin_account_sk_operations o UNION ALL SELECT row_to_json(p) FROM product_operations p WHERE action LIKE 'account_sk_%'")).rows);
  assert(!log.includes('sk-'));
});
