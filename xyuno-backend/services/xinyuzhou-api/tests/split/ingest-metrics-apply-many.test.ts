import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgIngestMetricsStore} from '../../src/data/ingest/ingest-metrics.js';
import type {MetricValueChange} from '../../src/shared/ingest-metrics.js';

async function setup(t:test.TestContext){
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    return {db,store:new PgIngestMetricsStore(db)};
}
const day=(n:number)=>new Date(Date.UTC(2026,10,1+n,-8));
const cell=(key:string,revision:number,value:number|string|null,extra:Partial<MetricValueChange>={}):MetricValueChange=>({
    metric:'users.daily.'+key,metric_version:1,tenant_id:'dealer-1',grain:'day',period_start:day(0),node_id:'client-a',
    value:value as number|null,status:'provisional',fact_watermark:new Date('2026-11-25T08:15:00.123Z'),revision,...extra});
const rows=(db:Database)=>db.query(`SELECT metric,metric_version,tenant_id,grain,period_start::text,node_id,value::text,status,
    fact_watermark::text,revision::text FROM business_archive.metric_values ORDER BY metric,metric_version,tenant_id,grain,period_start,node_id`).then(r=>r.rows);
const precise='12345678901234567890.123456789';
const initial=[cell('lower',5,10),cell('equal',5,20),cell('higher',5,30),cell('to_null',5,40),cell('to_precise',5,50),
    cell('minute',5,60,{grain:'minute',period_start:new Date('2026-11-25T00:15:00.250Z'),node_id:'*'})];
// Each key appears once, as the caller must guarantee.
const batch=[cell('new',1,1.5),cell('higher',7,31.25),cell('equal',5,999),cell('lower',3,999),cell('null_new',0,null),
    cell('precise_new',2,precise),cell('to_null',6,null),cell('to_precise',6,precise),cell('lower',4,1,{node_id:'client-b'}),
    cell('minute',6,61,{grain:'minute',period_start:new Date('2026-11-25T00:15:00.250Z'),node_id:'*'}),
    cell('minute',1,62,{grain:'minute',period_start:new Date('2026-11-25T00:16:00.250Z'),node_id:'*'}),
    cell('equal',5,1,{period_start:day(1)})];

test('applyMany returns the outcomes of apply and leaves the same rows',async t=>{
    const single=await setup(t),many=await setup(t);
    for(const v of initial){await single.store.apply(v);await many.store.apply(v)}
    const expected=[];
    for(const v of batch)expected.push(await single.store.apply(v));
    const actual=await many.store.applyMany(batch);
    assert.deepEqual(expected,['accepted','accepted','duplicate','stale','accepted','accepted','accepted','accepted','accepted','accepted','accepted','accepted']);
    assert.deepEqual(actual,expected);
    const after=await rows(many.db);
    assert.deepEqual(after,await rows(single.db));
    assert.equal(after.find(r=>r.metric==='users.daily.precise_new')?.value,precise);
    assert.equal(after.find(r=>r.metric==='users.daily.to_null')?.value,null);
    assert.equal(after.find(r=>r.metric==='users.daily.equal'&&r.period_start.startsWith('2026-11-01'))?.value,'20');
});

test('applyMany with no values does not query',async t=>{
    const {db,store}=await setup(t);
    const query=t.mock.method(db,'query');
    assert.deepEqual(await store.applyMany([]),[]);
    assert.equal(query.mock.callCount(),0);
});

test('applyMany writes 500 values with at most two queries',async t=>{
    const {db,store}=await setup(t);
    const keys=Array.from({length:500},(_,i)=>'k'+String(i).padStart(3,'0'));
    await store.applyMany(keys.slice(0,250).map((k,i)=>cell(k,5,i)));
    const query=t.mock.method(db,'query');
    // The first 250 keys exist at revision 5 and get a higher (i%3=0), equal (1) or lower (2) revision; the other 250 are new.
    const next=keys.map((k,i)=>cell(k,i>=250||i%3===0?9:i%3===1?5:4,i+0.5));
    const outcomes=await store.applyMany(next);
    assert.ok(query.mock.callCount()<=2,'queries: '+query.mock.callCount());
    assert.deepEqual(outcomes,keys.map((_,i)=>i>=250||i%3===0?'accepted':i%3===1?'duplicate':'stale'));
    const stored=await rows(db);
    assert.equal(stored.length,500);
    assert.deepEqual(stored.map(r=>r.revision),keys.map((_,i)=>i>=250||i%3===0?'9':'5'));
});
