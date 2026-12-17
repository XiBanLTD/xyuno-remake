import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {FrozenModeration} from '../../src/business/cases/frozen-moderation.js';

test('frozen moderation bounds leases and waits for active lanes on failure and shutdown',async()=>{
    const entered=Promise.withResolvers();
    const release=Promise.withResolvers();
    const failure=new Error('synthetic job error');
    const finalized=[];
    let acquired=0;
    let active=true;
    let settled=false;
    const policy={version:'test',mode:'enforce'};
    const service=new FrozenModeration({
        async take() {
            return {id:++acquired,tenant_id:'test',evidence:{},policy,active:false};
        },
        async finish(job) {
            if(job.id===1) throw failure;
            finalized.push(job.id);
            if(finalized.length===3) entered.resolve();
            await release.promise;
        },
    },async()=>policy,{check:()=>assert.fail('inactive cases must not call detection')},
    ()=>assert.fail('inactive cases must not inspect media'),()=>assert.fail('inactive cases must not receive AI evidence'));

    const run=service.drain(()=>active).finally(()=>{settled=true;});
    const failureCheck=assert.rejects(run,error=>{
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors,[failure]);
        return true;
    });
    await entered.promise;
    assert.equal(acquired,4);
    active=false;
    await setImmediate();
    assert.equal(settled,false);
    release.resolve();
    await failureCheck;
    assert.deepEqual(finalized.toSorted(),[2,3,4]);
    assert.equal(acquired,4);
});
