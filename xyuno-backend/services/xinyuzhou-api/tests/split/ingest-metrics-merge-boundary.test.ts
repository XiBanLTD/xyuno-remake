import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgIngestMetricsStore} from '../../src/data/ingest/ingest-metrics.js';
import {IngestMetrics} from '../../src/business/ingest/ingest-metrics.js';
import {parseMetricItem} from '../../src/shared/ingest-metrics.js';
import type {IngestMetricsStore} from '../../src/business/ports/ingest-metrics.js';
import {metricRows} from './generators/ingest-metrics.js';
async function setup(t:test.TestContext){
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    return {db,store:new PgIngestMetricsStore(db)};
}
const daily=(revision:number,data:Record<string,unknown>,tenant='dealer-1',date='2026-11-25')=>({type:'users.daily',schema_version:1,metric_version:1,tenant_id:tenant,
    period:{grain:'day',date},revision,status:'provisional',fact_watermark:'2026-11-25T16:15:00+08:00',data});
const allKeys=['dau','wau','mau','active_90d','new','login_users','logins'];
/** The pre-change per-value loop, kept as the reference. */
async function legacy(store:IngestMetricsStore,items:unknown[],node:string){
    const results=[];
    for(const [index,item] of items.entries()){
        const parsed=parseMetricItem(item,node);
        if(!parsed.ok){results.push({index,result:'rejected',reason:parsed.reason,...(parsed.field?{field:parsed.field}:{})});continue}
        const outcomes=[];
        for(const value of parsed.values)outcomes.push(await store.apply(value));
        results.push({index,result:outcomes.includes('accepted')?'accepted':outcomes.includes('duplicate')?'duplicate':'stale'});
    }
    return results;
}
/** Records every statement sent through the Database and every transaction or connection taken around it. */
function instrument(t:test.TestContext,db:Database){
    const sql:string[]=[];
    const query=db.query.bind(db);
    t.mock.method(db,'query',(text:string,args?:unknown[])=>{sql.push(text);return query(text,args)});
    const transaction=t.mock.method(db,'transaction');
    return {sql,transactions:transaction,writes:()=>sql.filter(text=>/\bINSERT\s+INTO\b/i.test(text)),reads:()=>sql.filter(text=>!/\b(INSERT|UPDATE|DELETE)\b/i.test(text))};
}
const tenantItems=(count:number,revision:number,keys:string[]=['dau'])=>Array.from({length:count},(_,i)=>daily(revision,Object.fromEntries(keys.map(k=>[k,i])),'t'+String(i).padStart(3,'0')));

test('500 new items are stored with one write and no query',async t=>{
    const {db,store}=await setup(t);
    const spy=instrument(t,db);
    const results=await new IngestMetrics(store).receive(tenantItems(500,1),'client-a');
    assert.equal(spy.sql.length,1,'statements: '+spy.sql.length);
    assert.equal(spy.writes().length,1);
    assert.equal(spy.reads().length,0);
    assert.equal(spy.transactions.mock.callCount(),0);
    assert.equal(results.length,500);
    assert.ok(results.every((r,i)=>r.index===i&&r.result==='accepted'));
    assert.equal((await metricRows(db)).length,500);
});
test('500 items carrying seven values each (3500 values) are still one write',async t=>{
    const {db,store}=await setup(t);
    const spy=instrument(t,db);
    const results=await new IngestMetrics(store).receive(tenantItems(500,1,allKeys),'client-a');
    assert.equal(spy.sql.length,1);
    assert.equal(spy.writes().length,1);
    assert.ok(results.every(r=>r.result==='accepted'));
    assert.equal((await metricRows(db)).length,3500);
});
test('a 500-item batch of accepted, duplicate and stale values costs one write and one lookup',async t=>{
    const {db,store}=await setup(t);
    const service=new IngestMetrics(store);
    await service.receive(tenantItems(500,5),'client-a');
    // i%3=0 higher revision, 1 equal, 2 lower.
    const next=tenantItems(500,5).map((item,i)=>({...item,revision:i%3===0?9:i%3===1?5:4}));
    const spy=instrument(t,db);
    const results=await service.receive(next,'client-a');
    assert.equal(spy.sql.length,2,'statements: '+spy.sql.length);
    assert.equal(spy.writes().length,1);
    assert.equal(spy.reads().length,1);
    assert.deepEqual(results.map(r=>r.result),next.map((_,i)=>i%3===0?'accepted':i%3===1?'duplicate':'stale'));
    assert.deepEqual((await metricRows(db)).map(r=>r.revision),next.map((_,i)=>i%3===0?'9':'5'));
});
test('dry run, an oversized batch and an empty batch never reach the database; checkpoints stay one write each',async t=>{
    const {db,store}=await setup(t);
    const service=new IngestMetrics(store);
    const spy=instrument(t,db);
    const dry=await service.receive([...tenantItems(499,1),{...daily(1,{dau:1}),type:'users.secret'}],'client-a',true);
    assert.equal(dry.filter(r=>r.result==='accepted').length,499);
    assert.deepEqual(dry[499],{index:499,result:'rejected',reason:'unknown_metric',field:'type'});
    await assert.rejects(service.receive(tenantItems(501,1),'client-a'),{code:'invalid_request'});
    await assert.rejects(service.receive([],'client-a'),{code:'invalid_request'});
    assert.equal(spy.sql.length,0);
    const checkpoint=(stream:string)=>({stream,acked_through_seq:1,pending:0,blocked:0});
    const results=await service.receiveCheckpoints([checkpoint('a'),{stream:'Bad Stream'},checkpoint('b'),checkpoint('c')],'client-a');
    assert.deepEqual(results.map(r=>r.result),['accepted','rejected','accepted','accepted']);
    assert.equal(spy.sql.length,3);
    assert.equal((await store.checkpoints()).length,3);
    assert.equal((await metricRows(db)).length,0);
});
test('an injected applyMany failure on a 500-item mixed batch leaves the rows and results of the per-value reference',async t=>{
    const ref=await setup(t),got=await setup(t);
    const seed=tenantItems(200,5);
    await legacy(ref.store,seed,'client-a');await legacy(got.store,seed,'client-a');
    // Accepted (higher), duplicate (equal), stale (lower), rejected (negative value) and a second period for new cells.
    const batch=tenantItems(500,5).map((item,i)=>i%5===3?{...item,data:{dau:-1}}:i>=300?item:{...item,revision:i%3===0?9:i%3===1?5:4});
    const expected=await legacy(ref.store,batch,'client-a');
    const apply=t.mock.method(got.store,'apply');
    const applyMany=t.mock.method(got.store,'applyMany',async()=>{throw new Error('merged statement failed')});
    const warn=t.mock.method(console,'warn',()=>{});
    const actual=await new IngestMetrics(got.store).receive(batch,'client-a');
    assert.deepEqual(new Set(expected.map(r=>r.result)),new Set(['accepted','duplicate','stale','rejected']));
    assert.deepEqual(actual,expected);
    assert.deepEqual(await metricRows(got.db),await metricRows(ref.db));
    assert.equal(applyMany.mock.callCount(),1);
    assert.equal(apply.mock.callCount(),expected.filter(r=>r.result!=='rejected').length);
    assert.equal(warn.mock.callCount(),1);
});
test('a database error inside the merged statement rolls it back and the per-value path commits the same rows and throws the same error',async t=>{
    const ref=await setup(t),got=await setup(t);
    // The third value violates a constraint only this test adds, so the merged statement fails as a whole.
    for(const {db} of [ref,got])await db.query('ALTER TABLE business_archive.metric_values ADD CONSTRAINT test_no_777 CHECK (value IS DISTINCT FROM 777)');
    const items=[daily(1,{dau:1},'t1'),daily(1,{dau:2},'t2'),daily(1,{dau:777},'t3'),daily(1,{dau:4},'t4')];
    const failure=await legacy(ref.store,items,'client-a').then(()=>assert.fail('reference must throw'),(error:unknown)=>error as {message:string;code?:string});
    const applyMany=t.mock.method(got.store,'applyMany');
    t.mock.method(console,'warn',()=>{});
    const spy=instrument(t,got.db);
    await assert.rejects(new IngestMetrics(got.store).receive(items,'client-a'),(error:{message:string;code?:string})=>{
        assert.equal(error.message,failure.message);
        assert.equal(error.code,failure.code);
        return true;
    });
    assert.equal(applyMany.mock.callCount(),1);
    // One failed merged statement, then apply for t1, t2 and the failing t3; t4 is never reached.
    assert.equal(spy.sql.length,4);
    const rows=await metricRows(got.db);
    assert.deepEqual(rows.map(r=>r.tenant_id),['t1','t2']);
    assert.deepEqual(rows,await metricRows(ref.db));
});
