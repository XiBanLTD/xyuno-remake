import { test, expect } from "bun:test";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
test("isolated ledger: concurrent retries, failed release, unknown reconciliation and refund stay single-effect", async () => {
 const admin = new pg.Client({host:"127.0.0.1",database:"postgres"}); await admin.connect();
 const database="billing_fault_"+randomUUID().replaceAll("-","");
 await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
 const pool=new pg.Pool({host:"127.0.0.1",database});
 try {
  await pool.query(readFileSync(new URL("../../backend/billing/002_billing.sql",import.meta.url),"utf8"));
  await pool.query("SELECT billing.adjust('t','u','fund',1000,'fixture')");
  await pool.query("INSERT INTO billing.prices(model,mode,unit_price,max_charge) VALUES('m','per_success',37,50)");
  const reserve=async(id:string)=>(await pool.query("SELECT billing.reserve('t','u',$1,$1,'m',1) v",[id])).rows[0].v;
  const finish=async(id:string,outcome:string)=>(await pool.query("SELECT billing.finish('t','u',$1,$2,NULL,NULL,NULL,'fixture') v",[id,outcome])).rows[0].v;
  await Promise.all(Array.from({length:8},()=>reserve('failed')));
  expect((await pool.query("SELECT held FROM billing.wallets")).rows[0].held).toBe('37');
  await Promise.all(Array.from({length:8},()=>finish('failed','failed')));
  expect((await pool.query("SELECT balance,held FROM billing.wallets")).rows[0]).toEqual({balance:'1000',held:'0'});
  await reserve('unknown'); await finish('unknown','unknown'); await finish('unknown','unknown');
  expect((await pool.query("SELECT status,charged FROM billing.executions WHERE request_id='unknown'")).rows[0]).toEqual({status:'pending_reconcile',charged:'0'});
  expect((await pool.query("SELECT held FROM billing.wallets")).rows[0].held).toBe('37');
  await pool.query("UPDATE billing.executions SET reconcile_after=now()-interval '1 second' WHERE request_id='unknown'");
  await pool.query("SELECT billing.reconcile()"); await pool.query("SELECT billing.reconcile()");
  expect((await pool.query("SELECT balance,held FROM billing.wallets")).rows[0]).toEqual({balance:'1000',held:'0'});
  await reserve('success'); await finish('success','success'); await finish('success','success');
  await Promise.all(Array.from({length:8},()=>pool.query("SELECT billing.adjust('t','u','refund:success',37,'refund')")));
  expect((await pool.query("SELECT balance,held FROM billing.wallets")).rows[0]).toEqual({balance:'1000',held:'0'});
  const counts=(await pool.query("SELECT operation_id,count(*)::int n FROM billing.entries GROUP BY operation_id")).rows;
  expect(counts.every(row=>row.n===1)).toBe(true); expect(counts.length).toBe(8);
 } finally {await pool.end();await admin.query(`DROP DATABASE ${database}`);await admin.end();}
});
