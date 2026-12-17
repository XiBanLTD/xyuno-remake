import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgRiskReviewStore} from '../../src/data/security-audit/risk-reviews.js';
import {PgAuditStore} from '../../src/data/security-audit/repository.js';
import {RiskReviews} from '../../src/business/security-audit/risk-reviews.js';
import {SecurityAudit} from '../../src/business/security-audit/service.js';
import {betaAccountsRead,betaAccountsWrite} from '../../src/business/product/accounts.js';
import type {ProductAccountsRepository} from '../../src/business/ports/product-accounts.js';
import {adminListener} from '../../src/api/review-http.js';
import {riskSuspension} from '../../src/api/security-audit/risk-suspension.js';
import type {AdminRequest} from '../../src/api/router.js';

test('confirmed Business evidence crosses signed loopback ingress into account write and authorized detail',async()=>{
 const admin=new pg.Client({host:'127.0.0.1',database:'postgres'});await admin.connect();
 const name='risk_chain_'+randomUUID().replaceAll('-','');await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');
 const db=new Database({host:'127.0.0.1',database:name});
 const actor={id:'chain-root',role:'superadmin',tenant_id:null};
 let server:ReturnType<typeof adminListener>|undefined;
 try {
  await migrateCaseSchema(db);
  await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,raw,account_id,tenant_id,link_evidence) VALUES('chain-audit','chain-request','query_security_check_pro',now(),'R3','{"source":"realtime_guardrail","input_attribution":"current_user","content_source":"current_user","direction":"input"}','chain-account','chain-tenant','{"direction":"input"}')`);
  const reviews=new RiskReviews(new PgRiskReviewStore(db));
  const audit=new SecurityAudit(new PgAuditStore(db),{} as never);
  const opened=await reviews.open({audit_record_id:'chain-audit',tenant_id:'chain-tenant',account_id:'chain-account',direction:'input'});
  await reviews.decide(actor,opened.id,{revision:0,conclusion:'confirmed',reason:'证据核实'});
  // Minimal AccountRepository adapter uses only this disposable database; no runtime account store.
  await db.query(`CREATE TABLE chain_accounts(id text PRIMARY KEY,tenant_id text,product_status text,reason text);CREATE TABLE chain_operations(id text,actor_id text,tenant_id text,action text,account_id text,details jsonb);INSERT INTO chain_accounts VALUES('chain-account','chain-tenant','active',NULL)`);
  const account=(args:unknown[])=>db.query(`SELECT * FROM chain_accounts WHERE id=$1 AND ($2::text IS NULL OR tenant_id=$2)`,args);
  const effects:string[]=[];
  const repository={lockAccount:account,findAccount:account,
   setStatus:(args:unknown[])=>db.query('UPDATE chain_accounts SET product_status=$2,reason=$3 WHERE id=$1',args),
   revokeSessions:async()=>{effects.push('sessions');},removeVisits:async()=>{effects.push('visits');},
   recordOperation:(args:unknown[])=>db.query('INSERT INTO chain_operations VALUES($1,$2,$3,$4,$5,$6)',args),
   activityDays:async()=>({rows:[]}),contactDetails:async()=>({}),recentOperations:(args:unknown[])=>db.query('SELECT * FROM chain_operations WHERE account_id=$1',args)
  } as unknown as ProductAccountsRepository;
  let delegated:AdminRequest|undefined;
  const token='chain-token-'.repeat(4),secret='chain-signature-'.repeat(4);
  server=adminListener(token,async input=>{delegated=input;return betaAccountsWrite(repository,{operation:'patch',accountId:'chain-account',tenant:null,actor:input.actor,body:input.body});},false,undefined,undefined,secret);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const source={risk_review_id:opened.id,audit_record_id:'chain-audit',tenant_id:'chain-tenant'};
  const body={status:'suspended',expected_status:'active',reason:'经人工核实停用',risk_source:source};
  const path='/admin/v1/product/accounts/chain-account';
  await riskSuspension({actor,method:'PATCH',path,url:new URL(path,origin),body,requestId:'chain-idempotency'},reviews,audit,{origin,token},secret,false);
  assert.equal((delegated!.actor as {riskSourceVerified?:boolean}).riskSourceVerified,true);
  assert.equal(delegated!.actor.id,actor.id);assert.deepEqual(delegated!.body,body);assert.equal(delegated!.requestId,'chain-idempotency');
  const read=(role:string)=>betaAccountsRead(repository,{operation:'detail',accountId:'chain-account',tenant:null,query:{},actor:{id:'reader',role}});
  const detail=await read('superadmin') as any;
  assert.equal(detail.product_status,'suspended');assert.equal(detail.reason,body.reason);
  assert.equal(detail.actions[0].actor_id,actor.id);assert.equal(detail.actions[0].details.reason,body.reason);
  assert.deepEqual(detail.actions[0].details.risk_source,{...source,account_id:'chain-account'});
  for(const role of ['admin','reviewer','dealer']){const limited=await read(role) as any;assert.equal(limited.actions[0].details.risk_source,undefined);assert.equal(limited.actions[0].details.reason,body.reason);}
  assert.deepEqual(effects,['sessions','visits']);
  await assert.rejects(reviews.detail({id:'outsider',role:'reviewer',tenant_id:'other',permissions:['product.security-risk.review']},opened.id));
 } finally {
  if(server)await new Promise<void>((resolve,reject)=>server!.close(error=>error?reject(error):resolve()));
  await db.pool.end();await admin.query('DROP DATABASE '+name);await admin.end();
 }
});
