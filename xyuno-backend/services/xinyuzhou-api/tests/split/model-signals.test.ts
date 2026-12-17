import test from 'node:test';
import assert from 'node:assert/strict';
import { modelSignal, ModelSignalReader } from '../../src/business/inference/model-signals.js';
test('1212 sample and failure boundaries', () => {
    assert.equal(modelSignal(100,100),'普通');
    for (const [failures, expected] of [[19,'流畅'],[20,'普通'],[59,'普通'],[60,'缓慢'],[99,'缓慢'],[100,'堵塞'],[160,'堵塞'],[161,'故障']] as const)
        assert.equal(modelSignal(failures,200), expected);
    assert.equal(modelSignal(0,0),'普通');
});
test('tenant isolation, concurrent single flight, expiry and cached errors', async () => {
    let now=0; const calls: string[]=[];
    const reader=new ModelSignalReader({aggregate: async tenant => {
        calls.push(tenant);
        if(tenant==='bad') throw Error('db unavailable');
        return [{model:'m',total:200,failures: tenant==='a'?0:200,timeout_count:0,rate_limited_count:0,fault_count:tenant==='a'?0:200}];
    }},()=>now);
    const first=reader.read('a'); assert.equal(reader.read('a'),first);
    assert.equal((await first)?.get('m')?.signal,'流畅');
    assert.equal((await reader.read('b'))?.get('m')?.signal,'故障');
    assert.equal(await reader.read('bad'),null);
    assert.equal(await reader.read('bad'),null);
    now=59999; await reader.read('a'); assert.deepEqual(calls,['a','b','bad']);
    now=60000; await reader.read('a'); await reader.read('bad');
    assert.deepEqual(calls,['a','b','bad','a','bad']);
});
test('expired tenants are evicted while pending queries remain single flight', async () => {
    let now=0; let finish!: (rows: []) => void;
    const reader=new ModelSignalReader({aggregate: tenant => tenant==='pending'
        ? new Promise(resolve => {finish=resolve;}) : Promise.resolve([])},()=>now);
    await reader.read('old');
    const pending=reader.read('pending'); await Promise.resolve();
    now=60001;
    await reader.read('new');
    assert.equal(reader.read('pending'),pending);
    const cache=(reader as unknown as {cache: Map<string,unknown>}).cache;
    assert.deepEqual([...cache.keys()],['pending','new']);
    finish([]); await pending;
    assert.deepEqual([...cache.keys()],['new']);
});
test('query errors emit a fixed observable event once per cached attempt', async () => {
    let reports=0;
    const reader=new ModelSignalReader({aggregate: async () => {throw Error('private database detail');}},Date.now,()=>{reports++;});
    assert.equal(await reader.read('private tenant'),null);
    assert.equal(await reader.read('private tenant'),null);
    assert.equal(reports,1);
});
test('one database shares a reader across HTTP consumers', async () => {
    const {modelSignalReaderForDatabase}=await import('../../src/runtime/model-signals.js');
    type Database=import('../../src/data/database.js').Database;
    const first={} as Database, second={} as Database;
    assert.equal(modelSignalReaderForDatabase(first),modelSignalReaderForDatabase(first));
    assert.notEqual(modelSignalReaderForDatabase(first),modelSignalReaderForDatabase(second));
});
