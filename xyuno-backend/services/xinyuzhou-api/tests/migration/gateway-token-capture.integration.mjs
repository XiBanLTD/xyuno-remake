import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
import { localPilotDatabase } from '../helpers/local-pilot-database.mjs';

test('free gateway calls retain actual usage independently of settlement and replay', async t => {
    let fixture;
    const counts = {prompt_tokens:30,completion_tokens:10,prompt_tokens_details:{cached_tokens:4}};
    const reply = (res, data, status=200) => {
        res.writeHead(status, {'Content-Type':'application/json'});
        res.end(JSON.stringify(data));
        return true;
    };
    const queued = new Set();
    let cancelId;
    fixture = await endpointFixture(t,'capture',{
        useRuntimeInference:true,
        createTestDatabase:process.env.XYUNO_PILOT_LOCAL_PG==='1'?localPilotDatabase:undefined,
        upstreamHandler:async (req,res) => {
            if (req.url.endsWith('/cancel')) {
                assert.ok(req.url.includes(cancelId));
                return reply(res,{error:{code:'already_completed'},usage:{prompt_tokens:5,completion_tokens:0}},409);
            }
            if (req.url.startsWith('/gateway/v1/requests/')) {
                const id=req.url.split('/').at(-1);
                return queued.has(id) && reply(res,{status:'completed',result:{assistant_text:'ok'},usage:counts});
            }
            if (req.url !== '/internal/v1/inference') return false;
            let raw='';
            for await (const chunk of req) raw+=chunk;
            const input=JSON.parse(raw).messages.at(-1).content;
            const id=req.headers['idempotency-key'], user=req.headers.authorization.slice('Bearer sk-endpoint-'.length);
            const args=['tenant-a',user,id];
            // The existing gateway settles free calls with null usage; Node can
            // independently observe any counters the upstream response supplied.
            await fixture.db.query("SELECT endpoint_capture_billing.reserve($1,$2,$3,'fp','qwen3.7-plus',3,'user','')",args);
            await fixture.db.query("SELECT endpoint_capture_billing.finish($1,$2,$3,'success',2,NULL)",args);
            if (input==='poll') {
                queued.add(id);
                return reply(res,{error:{code:'request_in_progress'}},409);
            }
            const usage = {
                missing:undefined, conflict:{prompt_tokens:32,completion_tokens:10}, onlyTotal:{total_tokens:99},
                pair:{prompt_tokens:10,completion_tokens:5},
            }[input];
            const reported = input==='normal' ? counts : usage;
            return reply(res,{choices:[{message:{content:'ok'},finish_reason:'stop'}],usage:reported});
        },
    });
    const request = (actor, content, key=randomUUID()) => fixture.call('POST','/v1/chat/completions',
        {model:'qwen3.7-plus',messages:[{role:'user',content}]},{actor,key});
    const id=randomUUID();
    await request('alice','normal',id);
    await request('alice','normal',id);
    await request('alice','poll');
    await request('bob','missing',id);
    const summary=async actor=>(await fixture.call('GET','/admin/v1/product/model-usage/summary'+(actor?'?user_id='+actor:''),
        undefined,{actor:'dealer'})).model;
    const all=await summary();
    assert.deepEqual([all.user_count,all.request_count,all.total_tokens,all.tokens_per_user,all.tokens_per_request,all.charged_microcredits],
        ['2','3','80','40.00','40.00','0']);
    assert.deepEqual([all.complete_count,all.missing_count,all.observed_source_count],['2','1','2']);
    assert.equal((await summary('bob')).total_tokens,null);
    const details=async()=>(await fixture.call('GET','/admin/v1/product/model-usage?user_id=alice&request_id='+id,
        undefined,{actor:'dealer'})).items[0];
    assert.deepEqual((await details()).usage,{prompt_tokens:30,completion_tokens:10,cached_tokens:4});
    // An inconsistent observation of the same stable ID cannot overwrite the
    // first pair or silently create another request.
    await request('alice','conflict',id);
    assert.equal((await summary('alice')).conflict_count,'1');
    assert.equal((await details()).usage_conflict,true);
    assert.equal((await details()).usage,null);
    for (const [first,second] of [['onlyTotal','pair'],['pair','onlyTotal']]) {
        const rid=randomUUID();
        await request('alice',first,rid);
        await request('alice',second,rid);
        const {model}=await fixture.call('GET','/admin/v1/product/model-usage/summary?request_id='+rid,undefined,{actor:'dealer'});
        assert.deepEqual([model.total_tokens,model.conflict_count],[null,'1']);
    }
    cancelId=randomUUID();
    await request('alice','missing',cancelId);
    const { InferenceService } = await import('../../src/runtime/inference-provider.js');
    const { LingxinInference } = await import('../../src/runtime/inference-gateway.js');
    const gateway=new LingxinInference({upstream:fixture.upstream,credential:{token:'fixture'}});
    const external={db:fixture.db,cancel:async()=>{}};
    const runtime=new InferenceService(gateway,external);
    const alice=await fixture.account('alice');
    await runtime.cancel({id:alice.account_id,credential:fixture.token('alice')},cancelId);
    assert.deepEqual((await fixture.db.query('SELECT usage FROM gateway_token_observations WHERE account_id=$1 AND request_id=$2',
        [alice.account_id,cancelId])).rows[0]?.usage,{prompt_tokens:5,completion_tokens:0});
});
