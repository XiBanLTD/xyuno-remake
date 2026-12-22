import test from 'node:test';
import assert from 'node:assert/strict';
import {localCaseDatabase} from '../helpers/case-split-postgres.js';
import {Database} from '../../src/data/database.js';
import {migrateCaseSchema} from '../../src/data/cases/migrations.js';
import {PgIngestMetricsStore} from '../../src/data/ingest/ingest-metrics.js';
import {IngestMetrics} from '../../src/business/ingest/ingest-metrics.js';
import {parseMetricItem} from '../../src/shared/ingest-metrics.js';
import type {IngestMetricsStore} from '../../src/business/ports/ingest-metrics.js';

async function setup(t:test.TestContext){
    const pg=await localCaseDatabase(),db=new Database(pg.config,'public');
    t.after(async()=>{await db.close();await pg.close();});
    await migrateCaseSchema(db);
    return {db,store:new PgIngestMetricsStore(db)};
}
const daily=(revision:number,data:Record<string,unknown>,tenant='dealer-1',date='2026-11-25')=>({type:'users.daily',schema_version:1,metric_version:1,tenant_id:tenant,
    period:{grain:'day',date},revision,status:'provisional',fact_watermark:'2026-11-25T16:15:00+08:00',data});
const online=(revision:number,value:number|null,start='2026-11-25T08:15:00+08:00')=>({type:'accounts.online',schema_version:1,metric_version:1,tenant_id:'*',
    period:{grain:'minute',start},revision,status:'final',fact_watermark:start,data:{online:value}});
const rows=(db:Database)=>db.query(`SELECT metric,metric_version,tenant_id,grain,period_start::text,node_id,value::text,status,
    fact_watermark::text,revision::text FROM business_archive.metric_values ORDER BY metric,metric_version,tenant_id,grain,period_start,node_id`).then(r=>r.rows);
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
const seed=[daily(5,{dau:10,new:1}),daily(5,{dau:20},'dealer-2'),online(5,3)];
const mixed=[
    daily(6,{dau:11,new:2}),            // accepted + accepted
    {...daily(1,{dau:1}),type:'users.secret'}, // rejected
    daily(5,{dau:20},'dealer-2'),       // duplicate
    daily(4,{dau:1},'dealer-2','2026-11-24'), // accepted (new period)
    daily(3,{dau:1,new:1},'dealer-3'),  // accepted
    online(2,4),                        // stale (seeded revision 5)
    daily(1,{dau:-1}),                  // rejected
    online(5,3,'2026-11-25T08:16:00+08:00'), // accepted
];

test('merged write returns the same results and rows as the per-value reference',async t=>{
    const ref=await setup(t),got=await setup(t);
    await legacy(ref.store,seed,'client-a');await legacy(got.store,seed,'client-a');
    const expected=await legacy(ref.store,mixed,'client-a');
    const applyMany=t.mock.method(got.store,'applyMany');
    const actual=await new IngestMetrics(got.store).receive(mixed,'client-a');
    assert.equal(applyMany.mock.callCount(),1);
    assert.deepEqual(actual,expected);
    assert.deepEqual(actual.map(r=>r.result),['accepted','rejected','duplicate','accepted','accepted','stale','rejected','accepted']);
    assert.deepEqual(await rows(got.db),await rows(ref.db));
});

test('a value mix inside one item merges as accepted, then duplicate, then stale',async t=>{
    const {store}=await setup(t);
    const service=new IngestMetrics(store);
    await service.receive([daily(5,{dau:1})],'client-a');
    // dau is equal (duplicate), new is a fresh cell (accepted) -> accepted
    assert.equal((await service.receive([daily(5,{dau:1,new:1})],'client-a'))[0].result,'accepted');
    // both equal -> duplicate
    assert.equal((await service.receive([daily(5,{dau:1,new:1})],'client-a'))[0].result,'duplicate');
    // both lower -> stale
    assert.equal((await service.receive([daily(4,{dau:1,new:1})],'client-a'))[0].result,'stale');
});

test('a batch without any valid value does not touch the store',async t=>{
    const {store}=await setup(t);
    const apply=t.mock.method(store,'apply'),applyMany=t.mock.method(store,'applyMany');
    const results=await new IngestMetrics(store).receive([{...daily(1,{dau:1}),type:'users.secret'},daily(1,{dau:-1})],'client-a');
    assert.deepEqual(results.map(r=>r.result),['rejected','rejected']);
    const dry=await new IngestMetrics(store).receive([daily(1,{dau:1})],'client-a',true);
    assert.deepEqual(dry,[{index:0,result:'accepted'}]);
    assert.equal(apply.mock.callCount()+applyMany.mock.callCount(),0);
});

test('duplicate cell keys, including the same instant written differently, use the per-value path without a log',async t=>{
    const ref=await setup(t),got=await setup(t);
    const items=[online(1,1,'2026-11-25T08:15:00+08:00'),online(2,2,'2026-11-25T00:15:00Z'),daily(1,{dau:1}),daily(3,{dau:3})];
    const expected=await legacy(ref.store,items,'client-a');
    const apply=t.mock.method(got.store,'apply'),applyMany=t.mock.method(got.store,'applyMany'),warn=t.mock.method(console,'warn',()=>{});
    const actual=await new IngestMetrics(got.store).receive(items,'client-a');
    assert.equal(applyMany.mock.callCount(),0);
    assert.equal(apply.mock.callCount(),4);
    assert.equal(warn.mock.callCount(),0);
    assert.deepEqual(actual,expected);
    assert.deepEqual(await rows(got.db),await rows(ref.db));
});

test('applyMany failure logs one line and falls back to the per-value path',async t=>{
    const ref=await setup(t),got=await setup(t);
    await legacy(ref.store,seed,'client-a');await legacy(got.store,seed,'client-a');
    const expected=await legacy(ref.store,mixed,'client-a');
    const apply=t.mock.method(got.store,'apply');
    t.mock.method(got.store,'applyMany',async()=>{throw new Error('x'.repeat(300))});
    const lines:string[]=[];
    t.mock.method(console,'warn',(line:string)=>{lines.push(line)});
    const actual=await new IngestMetrics(got.store).receive(mixed,'client-a');
    assert.deepEqual(actual,expected);
    assert.deepEqual(await rows(got.db),await rows(ref.db));
    assert.equal(apply.mock.callCount(),8);
    assert.equal(lines.length,1);
    assert.deepEqual(JSON.parse(lines[0]),{event:'ingest_metrics_batch_fallback',count:8,error:'x'.repeat(200)});
});

test('an error from the per-value path still propagates after the fallback',async t=>{
    const {store}=await setup(t);
    t.mock.method(store,'applyMany',async()=>{throw new Error('merged failed')});
    t.mock.method(store,'apply',async()=>{throw new Error('single failed')});
    t.mock.method(console,'warn',()=>{});
    await assert.rejects(new IngestMetrics(store).receive([daily(1,{dau:1})],'client-a'),{message:'single failed'});
});
