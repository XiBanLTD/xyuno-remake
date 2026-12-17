import test from 'node:test';
import assert from 'node:assert/strict';
import {betaAccountsWrite,redactAccountRiskSource} from '../../src/business/product/accounts.js';
import type {ProductAccountsRepository} from '../../src/business/ports/product-accounts.js';
const source={risk_review_id:'review',audit_record_id:'audit',tenant_id:'tenant'};
const body={status:'suspended',expected_status:'active',reason:'违规停用',risk_source:source};
test('verified risk suspension records internal source and preserves normal reason and side effects',async()=>{
 const effects:unknown[]=[];
 const repository={lockAccount:async()=>({rows:[{id:'account',tenant_id:'tenant',product_status:'active'}]}),setStatus:async(v:unknown)=>{effects.push(v);},revokeSessions:async()=>{effects.push('sessions');},removeVisits:async()=>{effects.push('visits');},recordOperation:async(v:unknown[])=>{effects.push(JSON.parse(v[5] as string));}} as unknown as ProductAccountsRepository;
 await betaAccountsWrite(repository,{operation:'patch',accountId:'account',tenant:null,actor:{id:'root',role:'superadmin',riskSourceVerified:true},body});
 assert.deepEqual(effects,[['account','suspended','违规停用'],'sessions','visits',{from:'active',to:'suspended',reason:'违规停用',risk_source:{...source,account_id:'account'}}]);
 for(const actor of [{id:'root',role:'superadmin'},{id:'admin',role:'admin',riskSourceVerified:true}])await assert.rejects(betaAccountsWrite(repository,{operation:'patch',accountId:'account',tenant:null,actor,body}));
 for(const operation of ['delete','batch-suspend'] as const)await assert.rejects(betaAccountsWrite(repository,{operation,accountId:'account',tenant:null,actor:{id:'root',role:'superadmin',riskSourceVerified:true},body}));
 await assert.rejects(betaAccountsWrite(repository,{operation:'patch',accountId:'account',tenant:null,actor:{id:'root',role:'superadmin',riskSourceVerified:true},body:{...body,risk_source:{...source,tenant_id:'other'}}}));
 assert.equal(effects.length,4);
});
test('account read redaction retains ordinary operation information without mutating stored data',()=>{
 const value={actions:[{created_at:new Date('2026-11-01'),action:'account_suspend',details:{reason:'违规停用',risk_source:source}}]};
 for(const role of [undefined,'admin','dealer','reviewer'])assert.deepEqual(redactAccountRiskSource(value,role),{actions:[{created_at:new Date('2026-11-01'),action:'account_suspend',details:{reason:'违规停用'}}]});
 assert.deepEqual(redactAccountRiskSource(value,'superadmin'),value);
 assert.deepEqual(value.actions[0].details.risk_source,source);
});
test('isolated PostgreSQL persists verified source in operations and reads it with Date intact',async()=>{
 const {default:pg}=await import('pg');
 const {randomUUID}=await import('node:crypto');
 const {PgProductAccountsRepository}=await import('../../src/data/repositories/product-accounts.js');
 const admin=new pg.Client({host:'127.0.0.1',port:5432,database:'postgres'});await admin.connect();
 const name='account_risk_'+randomUUID().replaceAll('-','');await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');
 const client=new pg.Client({host:'127.0.0.1',port:5432,database:name});
 try{
  await client.connect();
  await client.query(`CREATE TABLE accounts(id text PRIMARY KEY,tenant_id text,product_status text,suspension_reason text);
   CREATE TABLE browser_sessions(account_id text);CREATE TABLE account_activity_visits(account_id text);
   CREATE TABLE product_operations(id text PRIMARY KEY,actor_id text,tenant_id text,action text,resource_id text,details jsonb,created_at timestamptz DEFAULT now());
   INSERT INTO accounts VALUES('account','tenant','active','');INSERT INTO browser_sessions VALUES('account');INSERT INTO account_activity_visits VALUES('account')`);
  const repository=new PgProductAccountsRepository(client as never);
  await client.query('BEGIN');
  await betaAccountsWrite(repository,{operation:'patch',accountId:'account',tenant:null,actor:{id:'root',role:'superadmin',riskSourceVerified:true},body});
  await client.query('COMMIT');
  const account=(await client.query('SELECT * FROM accounts')).rows[0];assert.equal(account.product_status,'suspended');assert.equal(account.suspension_reason,'违规停用');
  assert.equal((await client.query('SELECT * FROM browser_sessions')).rowCount,0);
  assert.equal((await client.query('SELECT * FROM account_activity_visits')).rowCount,0);
  const actions=(await repository.recentOperations(['account'])).rows;
  assert.deepEqual((actions[0].details as Record<string,unknown>).risk_source,{...source,account_id:'account'});
  assert.ok(actions[0].created_at instanceof Date);
  const visible=redactAccountRiskSource({actions},'admin');assert.equal((visible.actions[0].details as Record<string,unknown>).risk_source,undefined);assert.equal(visible.actions[0].created_at,actions[0].created_at);
  assert.deepEqual(redactAccountRiskSource({actions},'superadmin').actions,actions);
 }finally{await client.end();await admin.query('DROP DATABASE '+name);await admin.end();}
});
