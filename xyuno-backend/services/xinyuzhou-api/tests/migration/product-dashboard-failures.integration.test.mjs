import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';
import {PgDashboardRepository} from '../../src/data/repositories/product-dashboard.js';

test('failure detail SQL scopes tenant, exact timestamps, feature and stable pagination',async()=>{
 const config={host:'127.0.0.1',port:5432,user:userInfo().username,database:'postgres'};
 const admin=new pg.Client(config),name='dashboard_failure_'+randomUUID().replaceAll('-','');await admin.connect();
 let client;
 try {
  await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');client=new pg.Client({...config,database:name});await client.connect();
  await client.query('CREATE TABLE product_usage_events(id text primary key,created_at timestamptz,tenant_id text,account_id text,feature text,source text,error_code text,duration_ms integer,publication_id text,result text)');
  for(let i=0;i<13;i++)await client.query("INSERT INTO product_usage_events VALUES($1,'2026-01-01T12:00:00Z','ta',$2,'session_save','library','save_limit_reached',10,null,'failure')",['a'+String(i).padStart(2,'0'),'user'+i]);
  await client.query("INSERT INTO product_usage_events VALUES('other','2026-01-01T12:00:00Z','tb','other-user','session_save','library','save_limit_reached',10,null,'failure'),('old','2025-01-01','ta','old','session_save','library','save_limit_reached',10,null,'failure'),('demo','2026-01-01T12:00:00Z','local-board-demo','demo','session_save','library','save_limit_reached',10,null,'failure')");
  const repo=new PgDashboardRepository(client),range=['ta',new Date('2026-01-01'),new Date('2026-01-02')];
  const first=await repo.failureDetails(range,'save_limit_reached','session_save',10,0),last=await repo.failureDetails(range,'save_limit_reached','session_save',10,10);
  assert.equal(first.total,13);assert.equal(last.total,13);assert.equal(first.items.length,10);assert.equal(last.items.length,3);assert.equal(first.items[0].id,'a12');assert.equal(new Set([...first.items,...last.items].map(r=>r.id)).size,13);
  assert.equal((await repo.failureDetails(range,'save_limit_reached','conversation_turn',10,0)).total,0);
  assert.equal((await repo.failureDetails([null,...range.slice(1)],'save_limit_reached',null,100,0)).total,14);
 }finally {if(client)await client.end();await admin.query('DROP DATABASE IF EXISTS '+name);await admin.end();}
});
