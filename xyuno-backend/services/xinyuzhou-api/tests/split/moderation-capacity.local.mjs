import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {Worker} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {fullDataNetworkGuard} from '../helpers/full-data-seed.mjs';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';

const durationSeconds = Number(process.env.XYUNO_CAPACITY_SECONDS ?? 10);
const nativeAccept = process.env.XYUNO_CAPACITY_NATIVE_ACCEPT==='1';
const batchSize = 20;
const clients = 1000;
const nodeCount = 10;
const ingress = '/internal/v1/generation-reviews';
const checks = [];
const round = value => Math.round(value * 100) / 100;

function percentiles(samples) {
    const sorted = samples.toSorted((a,b) => a-b);
    const percentile = p => sorted.length ? round(sorted[Math.ceil(p * sorted.length)-1]) : null;
    return {p95_ms:percentile(0.95),p99_ms:percentile(0.99)};
}

async function until(probe, timeout = 15000) {
    const end = performance.now() + timeout;
    do {
        const found = await probe();
        if (found) return found;
        await delay(100);
    } while (performance.now() < end);
    assert.fail('Timed out waiting for recovery');
}

async function detectorProcess(t) {
    const source = `
        const http = require('node:http');
        const server = http.createServer((req,res) => {
            if (req.url.startsWith('/hold/')) {
                process.send({held:true});
                return;
            }
            setTimeout(() => {
                res.setHeader('content-type','application/json');
                res.end(JSON.stringify({suggestion:'pass',risk_level:'R0',labels:[],request_id:req.url.slice(1)}));
            }, 15);
        });
        server.listen(0,'127.0.0.1',() => process.send({port:server.address().port}));
    `;
    const child = spawn(process.execPath,['-e',source],{stdio:['ignore','ignore','inherit','ipc']});
    const stopped = once(child,'exit');
    t.after(async()=>{child.kill(); await stopped;});
    const [{port}] = await once(child,'message');
    assert.ok(port);
    return {child,stopped,origin:'http://127.0.0.1:'+port};
}

async function clientProcess(t,fixture,tokens) {
    const program = `
        import {createXinyuzhouServer} from './src/runtime/server.ts';
        process.once('message', async options => {
            const runtime = createXinyuzhouServer(options);
            await runtime.business.ready;
            runtime.internal.listen(0,'127.0.0.1',() => process.send(runtime.internal.address().port));
        });
    `;
    const child = spawn(process.execPath,['--import','tsx','--input-type=module','-e',program],
        {stdio:['ignore','ignore','inherit','ipc']});
    const stopped = once(child,'exit');
    t.after(async()=>{child.kill(); await stopped;});
    child.send({
        role:'client',config:fixture.config,schema:fixture.db.schema,reviewToken:randomUUID(),
        caseArchivePeer:fixture.archivePeer,generationSubmissionTokens:tokens,
        assetStorage:null,
    });
    const port=await Promise.race([
        once(child,'message').then(([value])=>value),
        stopped.then(([code,signal])=>{throw Error('Client exited before listening: '+(signal??code));}),
    ]);
    return {origin:'http://127.0.0.1:'+port,async crash(){
        assert.ok(child.kill('SIGKILL'));
        assert.equal((await stopped)[1],'SIGKILL');
    }};
}

test('C12 capacity and fault evidence', {timeout:300000},async t=>{
    assert.ok(Number.isInteger(durationSeconds) && durationSeconds >= 1 && durationSeconds <= 40);
    assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS,'1','Start the actual Client and Business runtimes');
    for (const key of ['XYUNO_TEST_CASE_ARCHIVE','XYUNO_ENDPOINT_DATA_SEED','XYUNO_ENDPOINT_SCHEMA_ARCHIVE',
        'SECURITY_AUDIT_LOCAL_DATABASE_URL','GUARDRAIL_ACTIVE_PROVIDER','GUARDRAIL_GATEWAY_URL']) {
        assert.ok(!process.env[key], key+' cannot override the disposable cluster');
    }
    const network=fullDataNetworkGuard();
    t.after(()=>{
        checks.push({id:'C12.network_isolation',status:network.blocked?'fail':'pass',
            evidence:{non_loopback_requests:network.blocked}});
        network.release();
        const summary = Object.fromEntries(['pass','fail','error','skip'].map(status=>
            [status,checks.filter(item=>item.status===status).length]));
        console.log(JSON.stringify({schema_version:1,checks,summary,
            environment:{node:process.version,cpu_parallelism:availableParallelism(),
                database:'private temporary PostgreSQL Unix sockets, fsync off',runtime:'one Client intake and one Business listener in the test process',
                separate_client_process_for_crash_injection:true,burst_load:'isolated worker thread, one listener and one socket per request',
                listener:nativeAccept?'native loopback accept thread handing original sockets to Node HTTP':'direct Node HTTP listener',
                simulated_nodes:nodeCount,logical_clients:clients,detector_delay_ms:15}}));
    });

    const nodeTokens = Array.from({length:nodeCount},()=>randomUUID());
    const outside = randomUUID();
    const tenant = 'tenant-a';
    const tenantNodes = Object.fromEntries(nodeTokens.map((token,i)=>['node-'+i,token]));
    let detector = await detectorProcess(t);
    const holdIds = new Set();
    let reviewListener;
    if(nativeAccept) {
        const {listenWithNativeAccept}=await import('../helpers/native-loopback-accept.mjs');
        reviewListener=async server=>{
            const listener=listenWithNativeAccept(server);
            t.after(()=>listener.close());
            return 'http://127.0.0.1:'+listener.port;
        };
    }
    const f = await endpointFixture(t,'moderation-capacity',{caseArchive:true,separateAdminDatabase:true,reviewListener,
        generationSubmissionTokens:()=>({[tenant]:tenantNodes,'tenant-b':{outside}}),
        frozenModeration:{
            policy:async () => ({version:'capacity-v1',mode:'enforce',timeout_ms:5000,requests_per_minute:100}),
            detector:{async check(input,job) {
                const path = holdIds.has(job.case_id) ? '/hold/' : '/';
                const response = await fetch(detector.origin+path+input.dataId,{signal:input.signal,redirect:'error'});
                return response.json();
            }},
        }});
    const business = f.adminServer.business.db;
    const admin = (method,path,body,options={})=>f.call(method,'/admin/v1/product/'+path,body,{actor:'root',...options});
    const flow = await admin('POST','workflows',{tenant_id:tenant,domain:'review',source:'generation',
        config:{name:'容量验收',reviewers:['operator-root'],actions:['release'],reasons:[],checks:[]}});
    await admin('POST','workflows/'+flow.id+'/publish',{revision:flow.revision});

    const accounts = await Promise.all(nodeTokens.map(async (_,i)=>{
        const actor = 'capacity-owner-'+i;
        f.identities.set(actor,{tenant_id:tenant,user_id:actor,application_id:'app-fixture',token_id:'key-'+actor,
            scopes:['history:read','history:write','chat:text']});
        return (await f.account(actor)).account_id;
    }));
    const sample = (source_id,owner=0,source_version=1)=>({
        tenant_id:tenant,account_id:accounts[owner],source_id,source_version,generated_text:'合成审核样本',
    });
    let origin = f.reviewPeer.origin;
    async function call(path,body,token) {
        const response=await fetch(origin+ingress+path,{method:'POST',headers:{
            authorization:'Bearer '+token,'content-type':'application/json',
        },body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
        return {status:response.status,body:await response.json()};
    }
    async function submit(body,token=nodeTokens[0]) {
        const response=await call('',body,token);
        assert.equal(response.status,200,JSON.stringify(response.body));
        return response.body.data;
    }
    const lookup=(ids,token=nodeTokens[0])=>call('/lookup',{ids},token);
    const rows=async(id)=> (await business.query(`SELECT state,results,
        extract(epoch FROM j.checked_at-c.submitted_at)*1000 AS elapsed_ms
        FROM business_archive.frozen_moderation_jobs j JOIN business_archive.case_files c
            ON c.domain='review' AND c.case_id=j.case_id AND c.attempt_id=j.attempt_id
        WHERE j.case_id=$1`,[id])).rows[0];
    const finish=async id=>until(async()=>{
        const row=await rows(id);
        return row?.state==='completed' && row;
    });
    const order=async id=>(await business.query(
        "SELECT id,revision FROM business_archive.work_orders WHERE domain='review' AND case_id=$1",[id])).rows[0];
    const approve=async (id,options)=>{
        const row=await order(id);
        return admin('POST','work-orders/'+row.id+'/decide',{revision:row.revision,conclusion:'approved'},options);
    };
    const initial=[];
    for (let i=0;i<3;i++) {
        const started=performance.now();
        const accepted=await submit(sample('approval-sample-'+i));
        const detection=await finish(accepted.id);
        assert.equal(detection.results[0].assessment.level,'R0');
        assert.equal((await approve(accepted.id)).state,'completed');
        const result=await lookup([accepted.id]);
        assert.equal(result.body.data.items[0].execution.status,'applied');
        initial.push(round(performance.now()-started));
    }
    checks.push({id:'C12.approval',status:'pass',evidence:{samples_ms:initial,...percentiles(initial),operator:'synthetic HTTP approval'}});

    // Kill the actual mock process while its detector request is in flight. The case is
    // held by the normal frozen review gate and the restarted process handles a fresh case.
    const heldRequest=once(detector.child,'message');
    const crashBody=sample('detector-crash');
    const crashId='gen_'+createHash('sha256').update(JSON.stringify([tenant,accounts[0],crashBody.source_id,1])).digest('hex');
    holdIds.add(crashId);
    assert.equal((await submit(crashBody)).id,crashId);
    assert.deepEqual((await heldRequest)[0],{held:true});
    detector.child.kill('SIGKILL');
    assert.equal((await detector.stopped)[1],'SIGKILL');
    assert.equal((await finish(crashId)).results[0].reason,'provider_unconfirmed');
    await approve(crashId,{status:409,code:'case_detection_pending'});
    detector=await detectorProcess(t);
    const recovered=await submit(sample('detector-recovered'));
    assert.equal((await finish(recovered.id)).results[0].assessment.level,'R0');
    checks.push({id:'C12.detector_crash',status:'pass',evidence:{signal:'SIGKILL',false_passes:0,restarted_detection:true}});

    const faultBody=sample('disconnect-replay');
    const disconnected=await clientProcess(t,f,{[tenant]:tenantNodes,'tenant-b':{outside}});
    const abortAfterCommit=httpProxy(t,disconnected.origin,()=>disconnected.crash());
    origin=await abortAfterCommit.origin;
    await assert.rejects(call('',faultBody,nodeTokens[0]));
    origin=f.reviewPeer.origin;
    const responses=await Promise.all(Array.from({length:32},(_,i)=>submit(faultBody,nodeTokens[i%nodeCount])));
    assert.equal(new Set(responses.map(row=>row.id)).size,1);
    assert.equal(responses[0].id,abortAfterCommit.committedId());
    const old=responses[0], current=await submit({...faultBody,source_version:3});
    const late=await call('',{...faultBody,source_version:2},nodeTokens[0]);
    assert.equal(late.status,409);
    assert.equal(late.body.code,'case_superseded');
    const mixed=await lookup([old.id,current.id]);
    assert.equal(mixed.body.data.items.find(row=>row.id===old.id).validity.status,'superseded');
    assert.equal(mixed.body.data.items.find(row=>row.id===current.id).source_version,3);
    assert.deepEqual((await lookup([current.id],outside)).body.data,{items:[],errors:[{id:current.id,code:'not_found'}]});
    assert.equal((await call('',faultBody,outside)).status,403);
    delete tenantNodes['node-0'];
    assert.equal((await lookup([current.id])).status,401);
    assert.equal((await call('',faultBody,nodeTokens[0])).status,401);
    assert.equal((await lookup([current.id],nodeTokens[1])).body.data.items[0].id,current.id);
    tenantNodes['node-0']=nodeTokens[0];
    assert.equal((await f.db.query('SELECT count(*)::int n FROM generation_reviews WHERE source_id=$1',[faultBody.source_id])).rows[0].n,2);
    checks.push({id:'C12.disconnect_replay_tenant_revocation',status:'pass',evidence:{
        client_shutdown_signal:'SIGKILL',concurrent_replays:32,duplicate_effects:0,mismatches:0,unauthorized_reads_or_writes:0,stale_overwrites:0}});

    const businessListener=f.adminServer.internal;
    const {port}=businessListener.address();
    await new Promise(resolve=>{businessListener.close(resolve);businessListener.closeAllConnections();});
    const downAt=performance.now();
    const outage=await Promise.all(Array.from({length:12},(_,i)=>call('',sample('outage-'+i,i%nodeCount),nodeTokens[i%nodeCount])));
    assert.ok(outage.every(reply=>reply.status===504 && reply.body.code==='case_archive_result_unknown'));
    const unacked=async()=> (await f.db.query(`SELECT count(*)::int n FROM case_archive_outbox
        WHERE acknowledged_at IS NULL`)).rows[0].n;
    const backlog=await unacked();
    assert.equal(backlog,12);
    await new Promise(resolve=>businessListener.listen(port,'127.0.0.1',resolve));
    const reconnected=performance.now();
    await until(async()=>await unacked()===0,45000);
    assert.equal((await business.query(`SELECT count(*)::int n FROM business_archive.case_files
        WHERE domain='review' AND evidence->>'source_id' LIKE 'outage-%'`)).rows[0].n,12);
    checks.push({id:'C12.archive_backlog',status:'pass',evidence:{queued:backlog,recovered:backlog,
        outage_ms:round(reconnected-downAt),drain_ms:round(performance.now()-reconnected)}});

    const pool=[];
    for (let i=0;i<100;i++) pool.push((await submit(sample('lookup-seed-'+i,i%nodeCount),nodeTokens[i%nodeCount])).id);
    const maxLookup=await lookup(pool);
    assert.equal(maxLookup.body.data.items.length,100);
    assert.deepEqual(maxLookup.body.data.errors,[]);
    const profiles=[
        ['submit',{submit:200}],['single',{single:1000}],['batch',{batch:100}],['mixed',{submit:200,single:1000,batch:100}],
    ];
    async function operation(kind,tag,index) {
        const owner=index%nodeCount,token=nodeTokens[owner];
        if(kind==='submit') {
            const body=sample(tag+'-'+index,owner);
            const response=await call('',body,token);
            if(response.status!==200) return response;
            const expectedId='gen_'+createHash('sha256').update(JSON.stringify([tenant,accounts[owner],body.source_id,1])).digest('hex');
            const value=response.body.data;
            return value.id===expectedId && value.attempt_id===expectedId && value.source_version===1 && value.status==='pending'
                ? response : {status:422,body:{code:'submission_identity_mismatch'}};
        }
        const count=kind==='single'?1:batchSize;
        const ids=Array.from({length:count},(_,i)=>pool[(index+i)%pool.length]);
        const response=await lookup(ids,token);
        if(response.status===200 && (response.body.data.items.length!==count ||
            response.body.data.items.some(row=>!ids.includes(row.id) || row.attempt_id!==row.id))) {
            return {status:422,body:{code:'lookup_identity_mismatch'}};
        }
        return response;
    }
    async function measure(rates,seconds,tag) {
        const started=performance.now(), wallStart=Date.now();
        const events=[];
        const stats={};
        for(const [kind,rate] of Object.entries(rates)) {
            stats[kind]={latency:[],errors:{},succeeded:0,sent:0};
            for(let index=0;index<rate*seconds;index++) events.push({kind,index,offset:index*1000/rate});
        }
        events.sort((a,b)=>a.offset-b.offset);
        const pending=new Set();
        let peak=0, skipped=0, lag=0;
        for(let i=0;i<events.length;) {
            const elapsed=performance.now()-started;
            if(events[i].offset>elapsed) {
                await delay(Math.min(5,events[i].offset-elapsed));
                continue;
            }
            const {kind,index,offset}=events[i++];
            if(pending.size>=clients) {skipped++;continue;}
            const stat=stats[kind], begin=performance.now();
            lag=Math.max(lag,begin-started-offset);
            stat.sent++;
            const request=(async()=>{
                let error;
                try {
                    const response=await operation(kind,tag,index);
                    const failure=response.body.data?.errors?.[0]?.code;
                    if(response.status!==200 || failure) error=failure ?? response.body.code ?? String(response.status);
                } catch(cause) { error=cause.cause?.code ?? cause.code ?? cause.message; }
                stat.latency.push(performance.now()-begin);
                if(error) stat.errors[error]=(stat.errors[error]??0)+1;
                else stat.succeeded++;
            })().finally(()=>pending.delete(request));
            pending.add(request);peak=Math.max(peak,pending.size);
        }
        await Promise.all(pending);
        const elapsed=performance.now()-started;
        const outputs=Object.fromEntries(Object.entries(stats).map(([kind,stat])=>[kind,{
            target_qps:rates[kind],scheduled:rates[kind]*seconds,sent:stat.sent,succeeded:stat.succeeded,
            successful_qps:round(stat.succeeded/(elapsed/1000)),errors:stat.errors,
            error_rate:round((1-stat.succeeded/(rates[kind]*seconds))*100),...percentiles(stat.latency),
        }]));
        const accepted=rates.submit?(await f.db.query(`SELECT count(*)::int n,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY elapsed) p95_ms,
            percentile_cont(0.99) WITHIN GROUP (ORDER BY elapsed) p99_ms
            FROM (SELECT extract(epoch FROM (o.recorded_at-to_timestamp(($2::double precision+
                split_part(g.source_id,'-',2)::int * 1000.0/$3)/1000)))*1000 elapsed
             FROM generation_reviews g JOIN case_archive_outbox o ON o.case_id=g.id AND o.status='pending'
             WHERE g.source_id LIKE $1) persisted`,[tag+'-%',wallStart,rates.submit])).rows[0]:undefined;
        checks.push({id:'C12.capacity.'+tag,status:Object.entries(outputs).every(([kind,row])=>
            row.sent===row.scheduled && row.succeeded===row.sent && row.successful_qps>=row.target_qps*0.99 &&
            row.p95_ms<=(kind==='submit'?200:100))?'pass':'fail',
            evidence:{scheduled_seconds:seconds,elapsed_seconds:round(elapsed/1000),batch_size:batchSize,
                peak_in_flight:peak,skipped,maximum_schedule_lag_ms:round(lag),results:outputs,
                outbox_insert_from_schedule:accepted}});
    }

    const burstRequests=new Map();
    const recordBurstRequest=req=>{
        const marker=req.headers['x-c12-burst-request'];
        if(typeof marker==='string') burstRequests.set(marker,(burstRequests.get(marker)??0)+1);
    };
    f.reviewClient.internal.on('request',recordBurstRequest);
    const load = new Worker(new URL('../helpers/moderation-burst-worker.mjs',import.meta.url),{
        workerData:{url:origin+ingress+'/lookup',nodeTokens,pool,clients,coldRounds:nativeAccept?3:1},
    });
    t.after(()=>load.terminate());
    const [bursts] = await once(load,'message');
    f.reviewClient.internal.off('request',recordBurstRequest);
    for(const {tag,latency,maximumScheduleLagMs,elapsed,succeeded,errors,reusedSockets} of bursts) {
        const output={
            target_qps:null,scheduled:clients,sent:latency.length,succeeded,
            successful_qps:round(succeeded/(elapsed/1000)),errors,
            error_rate:round((1-succeeded/clients)*100),...percentiles(latency),
        };
        const expectedReusedSockets=tag.startsWith('cold-burst')?0:clients;
        const receiptCounts=Array.from({length:clients},(_,index)=>burstRequests.get(`${tag}:${index}`)??0);
        const receivedByClient=receiptCounts.filter(count=>count>0).length;
        const duplicateReceipts=receiptCounts.reduce((total,count)=>total+Math.max(0,count-1),0);
        checks.push({id:'C12.capacity.'+tag,status:output.sent===clients && succeeded===clients &&
            output.p95_ms<=100 && reusedSockets===expectedReusedSockets && receivedByClient===clients && !duplicateReceipts?'pass':'fail',
            evidence:{scheduled_seconds:0,elapsed_seconds:round(elapsed/1000),batch_size:batchSize,
                peak_in_flight:output.sent,skipped:clients-output.sent,maximum_schedule_lag_ms:round(maximumScheduleLagMs),
                reused_sockets:reusedSockets,received_by_client:receivedByClient,duplicate_receipts:duplicateReceipts,
                results:{single:output}}});
    }
    for(const [tag,rates] of profiles) await measure(rates,durationSeconds,tag);
    const detectorBacklog=async()=> (await business.query(`SELECT state,count(*)::int n FROM business_archive.frozen_moderation_jobs
        GROUP BY state ORDER BY state`)).rows;
    const beginning=await detectorBacklog();
    const drainStarted=performance.now();
    const observeMs=10000;
    const afterSnapshot=delay(observeMs).then(detectorBacklog);
    const countJobStates=async()=> (await business.query(`SELECT count(*)::int AS total,
        count(*) FILTER (WHERE state='completed' AND results @> '[{"assessment":{"level":"R0"}}]')::int AS confirmed,
        count(*) FILTER (WHERE state='completed' AND NOT results @> '[{"assessment":{"level":"R0"}}]')::int AS unconfirmed,
        count(*) FILTER (WHERE state IN ('pending','claimed','recorded'))::int AS outstanding,
        count(*) FILTER (WHERE state='cancelled')::int AS cancelled
        FROM business_archive.frozen_moderation_jobs`)).rows[0];
    let counts=await countJobStates();
    const maxDrainMs=120000;
    while(counts.outstanding && performance.now()-drainStarted<maxDrainMs) {
        await delay(1000);
        counts=await countJobStates();
    }
    const drainMs=round(performance.now()-drainStarted);
    const after=await afterSnapshot;
    const scanLatency=(await business.query(`SELECT count(*)::int n,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY elapsed) p95_ms,
        percentile_cont(0.99) WITHIN GROUP (ORDER BY elapsed) p99_ms
        FROM (SELECT extract(epoch FROM (j.checked_at-c.submitted_at))*1000 elapsed
            FROM business_archive.frozen_moderation_jobs j JOIN business_archive.case_files c
            ON c.domain='review' AND c.case_id=j.case_id AND c.attempt_id=j.attempt_id
            WHERE j.state='completed') measured`)).rows[0];
    const expected=119+400*durationSeconds;
    const persisted=(await f.db.query("SELECT count(*)::int n FROM generation_reviews")).rows[0].n;
    const archiveUnacknowledged=await unacked();
    checks.push({id:'C12.detector_backlog',status:counts.outstanding===0 && counts.total===persisted && counts.cancelled<=1 &&
        counts.unconfirmed===1 && counts.confirmed+counts.cancelled===persisted-1 && archiveUnacknowledged===0?'pass':'fail',
        evidence:{beginning,after,observation_seconds:observeMs/1000,max_drain_ms:maxDrainMs,
            drain_observed_after_ms:drainMs,archive_unacknowledged:archiveUnacknowledged,
            planned_frozen_jobs:expected,persisted_frozen_jobs:persisted,counts,scan_latency:scanLatency}});
    assert.equal(network.blocked,0);
    assert.ok(checks.every(row=>row.status==='pass'),'Some C12 thresholds were not met; see JSON evidence');
});

function httpProxy(t,target,afterCommit) {
    let committed;
    const origin=(async()=>{
        const proxy=createServer(async(req,res)=>{
            try {
                const chunks=[];
                for await(const chunk of req) chunks.push(chunk);
                const reply=await fetch(target+req.url,{method:'POST',headers:{
                    authorization:req.headers.authorization,'content-type':'application/json',
                },body:Buffer.concat(chunks)});
                assert.equal(reply.status,200);
                const id=(await reply.json()).data.id;
                await afterCommit();
                committed=id;
                res.destroy();
            } catch(error) { res.destroy(error); }
        });
        t.after(()=>new Promise(resolve=>{proxy.close(resolve);proxy.closeAllConnections();}));
        proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
        return 'http://127.0.0.1:'+proxy.address().port;
    })();
    return {origin,committedId:()=>committed};
}
