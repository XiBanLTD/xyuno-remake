import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import {localCaseDatabase} from './helpers/case-split-postgres.js';
import {PgProviderLeasesRepository} from '../src/data/repositories/inference-provider-leases.js';
import {PgProcurement} from '../src/data/repositories/procurement.js';

test('procurement submission freezes effective rate and report never fans out builtin calls',async()=>{
 const fixture=await localCaseDatabase();
 const client=new pg.Client(fixture.config); await client.connect();
 try {
 await client.query(`CREATE TABLE provider_executions(account_id text,request_id text,status text,observed_usage jsonb,response jsonb);
 CREATE TABLE provider_leases(account_id text,request_id text,provider_id text);
 CREATE TABLE procurement_connections(provider_id text,account_id text);
 CREATE TABLE procurement_rates(id bigint,account_id text,model text,effective_at timestamptz,input_rate numeric,cached_rate numeric,output_rate numeric,call_rate numeric);
 CREATE TABLE procurement_calls(user_account text,request_id text,account_id text,model text,rate_id bigint,started_at timestamptz DEFAULT clock_timestamp(),PRIMARY KEY(user_account,request_id));
 INSERT INTO provider_executions VALUES('u','r','prepared','{"prompt_tokens":1000000,"completion_tokens":0}',NULL);
 INSERT INTO provider_leases VALUES('u','r','p'); INSERT INTO procurement_connections VALUES('p','a');
 INSERT INTO procurement_rates VALUES(1,'a','external',now()-interval '1 day',2,2,2,0),(2,'a','external',now()+interval '1 day',999,999,999,0);`);
 const leases=new PgProviderLeasesRepository(client as any);
 await leases.submit(['u','r','external']);
 assert.equal((await client.query('SELECT rate_id FROM procurement_calls')).rows[0].rate_id,'1');
 await client.query("INSERT INTO procurement_rates VALUES(3,'a','external',now(),5,5,5,0)");
 await leases.submit(['u','r','external']);
 assert.equal((await client.query('SELECT count(*)::int n,min(rate_id)::text rate FROM procurement_calls')).rows[0].rate,'1');
 await client.query(`CREATE SCHEMA billing; CREATE TABLE billing.executions(model text,status text,created_at timestamptz);
 INSERT INTO billing.executions VALUES('qwen3.7-plus','settled',now());
 CREATE TABLE procurement_accounts(id text,name text,vendor text,unit text,threshold numeric,revision int,attempted_at timestamptz,sync_state text,created_at timestamptz);
 INSERT INTO procurement_accounts VALUES('a','A','qwen','CNY',0,1,NULL,'manual',now()),('l1','L1','lingxin','次',0,1,NULL,'manual',now()),('l2','L2','lingxin','次',0,1,NULL,'manual',now());
 CREATE TABLE procurement_balances(account_id text,balance numeric,paid numeric,granted numeric,available boolean,source text,reference text,observed_at timestamptz,recorded_at timestamptz);
 CREATE TABLE procurement_bills(account_id text,day date,reference text,amount numeric);`);
 const day=(await client.query("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS date_value")).rows[0].date_value;
 const rows=await new PgProcurement(client as any,'billing').report(day);
 assert.equal(rows.find(r=>r.id==='a')?.estimate,'2.00000000');
 for(const id of ['l1','l2']) assert.equal(Number(rows.find(r=>r.id===id)?.calls),0);
 } finally {await client.end();await fixture.close();}
});
