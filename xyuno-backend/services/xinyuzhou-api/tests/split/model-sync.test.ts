import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {validate,synchronizeModels,ModelDigestConflict,type ModelPeer} from '../../src/business/model-sync.js';
import {snapshotStore} from '../../src/data/model-sync.js';
import {modelPoller,readActiveModelSnapshot} from '../../src/runtime/model-sync.js';
import pg from 'pg';
import {createServer} from 'node:http';
import {once} from 'node:events';

const target={tenant_id:'t',node_id:'one'};
test('model transport requires TLS outside loopback',()=>{
    assert.throws(()=>modelPoller({...target,origin:'http://example.org',token:'t'.repeat(32)}));
});
test('model sync: durable receipt retry, stale, conflicting, malformed and withdrawn snapshots',async()=>{
    const pool=new pg.Pool({host:'127.0.0.1',database:'postgres'});
    const schema='model_test_'+randomUUID().replaceAll('-','');
    try {
        await pool.query('CREATE SCHEMA '+schema);
        const store=await snapshotStore(pool,schema,target);
        const model={id:'test',display_name:'Test',version:1,provider_id:'p',upstream_model:'m',
            context_tokens:2048,output_tokens:200,thinking_levels:[],pricing_ref:'p',guardrail_policy_ref:'g',
            permissions:[{configuration_ids:[],capabilities:['text']}]};
        let sequence='9007199254740993',withdrawn=false,invalid=false,node='one',attempts=0,pulls=0,corrupt=false;
        const payload=()=>JSON.stringify({...target,node_id:node,sequence,models:withdrawn?[]:[invalid?{...model,permissions:[]}:model]});
        const peer:ModelPeer={
            async latest(){return {event:{event_id:randomUUID(),sequence,emergency:withdrawn,
                digest:createHash('sha256').update(payload()).digest('hex')}};},
            async snapshot(){pulls++;return {payload:payload()+(corrupt?' ':'')};},
            async acknowledge(){if(++attempts===1) throw Error('lost ack');return {ok:true,lease_expires_at:new Date(Date.now()+30000).toISOString()};}
        };
        const run=()=>synchronizeModels(target,peer,store);
        await assert.rejects(run(),/lost ack/);
        assert.equal((await store.current())?.acked,false);
        assert.equal(await synchronizeModels(target,peer,await snapshotStore(pool,schema,target)),'unchanged');
        assert.equal(await run(),'unchanged');
        assert.equal(attempts,3);
        assert.equal(pulls,1);
        withdrawn=true;
        await assert.rejects(run(),ModelDigestConflict);
        sequence='9007199254740992';
        assert.equal(await run(),'stale');
        sequence='9007199254740994';
        node='other';
        await assert.rejects(run(),/target/);
        sequence='9007199254740995';node='one';withdrawn=false;invalid=true;
        await assert.rejects(run(),/release/);
        sequence='9007199254740996';invalid=false;corrupt=true;
        await assert.rejects(run(),/checksum/);
        assert.equal(attempts,3);
        assert.equal((await store.current())?.sequence,'9007199254740993');
        sequence='9007199254740997';corrupt=false;withdrawn=true;
        assert.equal(await run(),'applied');
        assert.equal((await store.current())?.acked,true);
        assert.deepEqual(JSON.parse((await pool.query('SELECT payload FROM '+schema+'.client_model_snapshots')).rows[0].payload).models,[]);
    } finally {
        await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
        await pool.end();
    }
});

test('model authorization fails closed across expiry, conflict, corrupt cache and cold recovery',async()=>{
    const pool=new pg.Pool({host:'127.0.0.1',database:'postgres'});
    const schema='model_test_'+randomUUID().replaceAll('-','');
    try {
        await pool.query('CREATE SCHEMA '+schema);
        let store=await snapshotStore(pool,schema,target);
        let sequence='1',salt='',lease=30000,acks=0;
        const failures:string[]=[];
        const conflict=(error:unknown)=>error instanceof ModelDigestConflict || (error instanceof AggregateError && error.cause instanceof ModelDigestConflict);
        const payload=()=>JSON.stringify({...target,sequence,models:[]})+salt;
        const peer:ModelPeer={
            async latest(){return {event:{event_id:randomUUID(),sequence,emergency:false,digest:createHash('sha256').update(payload()).digest('hex')}};},
            async snapshot(){return {payload:payload()};},
            async acknowledge(){acks++;return {ok:true,lease_expires_at:new Date(Date.now()+lease).toISOString()};},
            async failure(_event,code){failures.push(code);throw Error('report endpoint unavailable');}
        };
        const run=()=>synchronizeModels(target,peer,store);
        const read=()=>readActiveModelSnapshot(pool,schema,target);
        await run();
        assert.ok(await read());
        await pool.query('UPDATE '+schema+".client_model_snapshots SET lease_expires_at=now()-interval '1 second'");
        assert.equal(await read(),null);
        assert.equal(await run(),'unchanged');
        assert.ok(await read());
        store=await snapshotStore(pool,schema,target);
        assert.equal(await run(),'unchanged');
        assert.ok(await read());
        salt=' ';
        await assert.rejects(run(),conflict);
        assert.equal(await read(),null);
        salt='';
        await assert.rejects(run(),conflict);
        assert.equal(await read(),null);
        assert.ok(failures.includes('digest_conflict'));
        sequence='2';
        await run();
        assert.ok(await read());
        sequence='1';
        const before=acks;
        assert.equal(await run(),'stale');
        assert.equal(acks,before);
        assert.ok(await read());
        sequence='2';
        await pool.query('UPDATE '+schema+".client_model_snapshots SET payload='{}'");
        assert.equal(await read(),null);
        await assert.rejects(run());
        assert.equal(acks,before);
        sequence='3';lease=3600000;
        await assert.rejects(run(),error=> /lease/i.test(String(error instanceof AggregateError?error.cause:error)));
        assert.equal(await read(),null);
        lease=30000;
        assert.equal(await run(),'unchanged');
        assert.ok(await read());
    } finally {
        await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
        await pool.end();
    }
});

test('failed first fetch cannot activate after a newer release has been observed',async()=>{
    const pool=new pg.Pool({host:'127.0.0.1',database:'postgres'});
    const schema='model_test_'+randomUUID().replaceAll('-','');
    try {
        await pool.query('CREATE SCHEMA '+schema);
        const store=await snapshotStore(pool,schema,target);
        const payload=(sequence:string)=>JSON.stringify({...target,sequence,models:[]});
        const notice=(sequence:string)=>({event_id:randomUUID(),sequence,emergency:false,digest:createHash('sha256').update(payload(sequence)).digest('hex')});
        const old=notice('1'),newer=notice('2');
        await assert.rejects(synchronizeModels(target,{
            async latest(){return {event:newer};},
            async snapshot(){throw Error('offline');},
            async acknowledge(){throw Error('must not ack');}
        },store),/offline/);
        await store.activate(old,payload('1'));
        await assert.rejects(store.confirm(old,new Date(Date.now()+30000).toISOString(),payload('1')),/authorization changed/);
        assert.equal(await readActiveModelSnapshot(pool,schema,target),null);
        await synchronizeModels(target,{
            async latest(){return {event:newer};},
            async snapshot(){return {payload:payload('2')};},
            async acknowledge(){return {ok:true,lease_expires_at:new Date(Date.now()+30000).toISOString()};}
        },store);
        assert.equal((await readActiveModelSnapshot(pool,schema,target))?.sequence,'2');
    } finally {
        await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
        await pool.end();
    }
});

test('runtime cold start revokes cached authorization while disconnected and reconnects',async()=>{
    const pool=new pg.Pool({host:'127.0.0.1',database:'postgres'});
    const schema='model_test_'+randomUUID().replaceAll('-','');
    let online=false;
    let signalLatest:()=>void=()=>{};
    let signalAck:()=>void=()=>{};
    const disconnected=new Promise<void>(resolve=>{signalLatest=resolve;});
    const acknowledged=new Promise<void>(resolve=>{signalAck=resolve;});
    const payload=(sequence:string)=>JSON.stringify({...target,sequence,models:[]});
    const event=(sequence:string)=>({event_id:randomUUID(),sequence,emergency:false,digest:createHash('sha256').update(payload(sequence)).digest('hex')});
    const server=createServer((request,response)=>{
        response.setHeader('content-type','application/json');
        if(!online){response.statusCode=503;response.end('{}');signalLatest();return;}
        if(request.url?.endsWith('/latest'))response.end(JSON.stringify({event:event('2')}));
        else if(request.url?.includes('/snapshot/'))response.end(JSON.stringify({payload:payload('2')}));
        else {response.end(JSON.stringify({ok:true,lease_expires_at:new Date(Date.now()+30000).toISOString()}));signalAck();}
    });
    let stop:(()=>Promise<void>)|undefined;
    try {
        await pool.query('CREATE SCHEMA '+schema);
        const store=await snapshotStore(pool,schema,target);
        await synchronizeModels(target,{
            async latest(){return {event:event('1')};},
            async snapshot(){return {payload:payload('1')};},
            async acknowledge(){return {ok:true,lease_expires_at:new Date(Date.now()+30000).toISOString()};}
        },store);
        assert.ok(await readActiveModelSnapshot(pool,schema,target));
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        const address=server.address();
        assert.ok(address && typeof address!=='string');
        stop=modelPoller({...target,origin:'http://127.0.0.1:'+address.port,token:'t'.repeat(32),interval_ms:1000}).start(pool,schema,Promise.resolve());
        await disconnected;
        assert.equal(await readActiveModelSnapshot(pool,schema,target),null);
        online=true;
        await acknowledged;
        await stop();stop=undefined;
        assert.equal((await readActiveModelSnapshot(pool,schema,target))?.sequence,'2');
    } finally {
        await stop?.();
        server.closeAllConnections();
        await new Promise<void>(resolve=>server.close(()=>resolve()));
        await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
        await pool.end();
    }
});


test('binding digest permits legacy releases and rejects invalid or leaking fields',()=>{
    const model={id:'external',display_name:'External',version:1,provider_id:'provider',upstream_model:'m',
        context_tokens:2048,output_tokens:200,thinking_levels:[],pricing_ref:'p',guardrail_policy_ref:'g',
        permissions:[{configuration_ids:[],capabilities:['text']}]};
    const digest=createHash('sha256').update(JSON.stringify(['provider','vault/provider'])).digest('hex');
    const check=(value:unknown)=>{
        const payload=JSON.stringify({...target,sequence:'1',models:[value]});
        return validate(payload,{sequence:'1',digest:createHash('sha256').update(payload).digest('hex'),event_id:randomUUID(),emergency:false},target);
    };
    check(model);
    assert.equal(check({...model,binding_digest:digest}).models[0].binding_digest,digest);
    for(const invalid of [null,123,'A'.repeat(64),'a'.repeat(63),'a'.repeat(65),'g'.repeat(64)]) {
        assert.throws(()=>check({...model,binding_digest:invalid}),/binding digest/);
    }
    for(const extra of [{credential_ref:'vault/provider'},{secret:'secret'},{unexpected:true}]) {
        assert.throws(()=>check({...model,binding_digest:digest,...extra}),/fields/);
    }
    const builtin={...model,id:'qwen3.7-plus',provider_id:'lingxin',upstream_model:'qwen3.7-plus'};
    check(builtin);
    assert.throws(()=>check({...builtin,binding_digest:digest}),/binding digest/);
});
