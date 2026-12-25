import test from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../../src/data/database.js';
import {LegacyProductCore} from '../../src/runtime/product-core.js';
import {PgAdminOperationsRepository} from '../../src/data/repositories/product-operations-admin.js';
import {temporaryPostgres} from '../helpers/postgres.mjs';
// The cursor results are pinned in support-events-cursor.integration.mjs. This file pins the statements one poll runs: the newest visible
// seq (an aggregate over product_events) is read only when it is returned, never on an ordinary poll, and the partial index exists.
test('support event poll reads the newest seq only on the first read and on reset',async t=>{
 const pg=temporaryPostgres(),db=new Database(pg.config,'support_statements');
 t.after(async()=>{await db.close();pg.close();});await db.migrate();
 await new LegacyProductCore(db,'support_statements').migrate();
 await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('a1','one','a1','{}')");
 const poll=async(tenant,after)=>{
  const statements=[];
  const result=await db.transaction(c=>{
   const spy=new Proxy(c,{get(target,prop){
    if(prop==='query')return (q,...rest)=>{statements.push(typeof q==='string'?q:q.text);return target.query(q,...rest);};
    const member=target[prop];return typeof member==='function'?member.bind(target):member;
   }});
   return new PgAdminOperationsRepository(spy,()=> 'public').supportEvents(tenant,after);
  });
  return {result,aggregates:statements.filter(s=>/max\(/i.test(s)).length,statements:statements.length};
 };
 const seqs=[];for(const kind of ['support_ticket_changed','like','support_reply'])seqs.push(Number((await db.query('INSERT INTO product_events(account_id,kind,resource_id) VALUES($1,$2,$3) RETURNING seq::text s',['a1',kind,'T'])).rows[0].s));
 const newest=seqs[2];
 await t.test('index: partial on seq for the two support kinds',async()=>{
  const {rows}=await db.query("SELECT indexdef FROM pg_indexes WHERE schemaname='support_statements' AND indexname='product_events_support_seq'");
  assert.equal(rows.length,1);assert.match(rows[0].indexdef,/USING btree \(seq\) WHERE \(kind = ANY \(ARRAY\['support_ticket_changed'::text, 'support_reply'::text\]\)\)$/);
 });
 await t.test('first read (no cursor) reads the newest seq once',async()=>{
  const r=await poll('one',null);assert.deepEqual(r.result,{items:[],cursor:newest,reset:false});assert.deepEqual([r.aggregates,r.statements],[1,1]);
 });
 await t.test('poll with new events is one statement',async()=>{
  const r=await poll('one',0);assert.equal(r.result.items.length,2);assert.deepEqual([r.aggregates,r.statements],[0,1]);
 });
 await t.test('idle poll at the newest event is a page read plus a point lookup of the cursor, no aggregate',async()=>{
  const r=await poll('one',newest);assert.deepEqual(r.result,{items:[],cursor:newest,reset:false});assert.deepEqual([r.aggregates,r.statements],[0,2]);
  const fresh=await poll('one',0);assert.equal(fresh.aggregates,0);
 });
 await t.test('cursor 0 before any event needs no lookup',async()=>{
  const r=await poll('empty',0);assert.deepEqual(r.result,{items:[],cursor:0,reset:false});assert.deepEqual([r.aggregates,r.statements],[0,1]);
 });
 await t.test('reset reads the newest seq once to return it',async()=>{
  const r=await poll('one',newest+10);assert.deepEqual(r.result,{items:[],cursor:newest,reset:true});assert.deepEqual([r.aggregates,r.statements],[1,3]);
 });
});
