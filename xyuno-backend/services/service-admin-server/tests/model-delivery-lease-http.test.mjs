// Run with node --import tsx --test tests/model-delivery-http.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import pg from 'pg';
import { LegacyResponseCleaner } from '../src/infrastructure/credentials.ts';
import { createManagementApp } from '../src/api/app.ts';
import { ModelCatalogService } from '../src/business/model-catalog.ts';
import { ModelDelivery, createModelNodeGrantValidator } from '../src/business/model-delivery.ts';
import { PgModelCatalogStore } from '../src/data/model-catalog.ts';
import { PgModelDelivery } from '../src/data/model-delivery.ts';
import { readActiveModelSnapshot } from '../../xinyuzhou-api/src/runtime/model-sync.ts';
import { syncModelsOnce } from '../../xinyuzhou-api/src/runtime/model-sync.ts';

test('M07 HTTP and PG: independent node leases, expiry, restart, failure and rollback rejection', async t => {
  const admin = new pg.Pool({host:'127.0.0.1', database:'postgres'});
  const name = 'model_delivery_' + randomBytes(8).toString('hex');
  t.after(async () => {
    try { await admin.query('DROP DATABASE IF EXISTS ' + name); }
    finally { await admin.end(); }
  });
  await admin.query('CREATE DATABASE ' + name);
  const pool = new pg.Pool({host:'127.0.0.1', database:name});
  const catalog = new PgModelCatalogStore(pool);
  let server;
  // Close connections before dropping the disposable database.
  try {
    await catalog.initialize();
    await pool.query('CREATE SCHEMA client');
    const nodes = ['a','b','a'].map((tenant_id,i) => ({
      tenant_id, node_id:i===2?'offline':'same', token:randomBytes(32).toString('hex')
    }));
    const registry = nodes.map(({token,...node}) => ({
      ...node, token_sha256:createHash('sha256').update(token).digest('hex'),
      model_grants:node.tenant_id==='a'?[{model_id:'demo',configuration_ids:['config'],capabilities:['text']}]:[]
    }));
    const delivery = new ModelDelivery(new PgModelDelivery(pool), async () => registry);
    const app = createManagementApp({authenticate:async () => ({id:'test',role:'superadmin'})},
      new LegacyResponseCleaner([]), {modelDelivery:delivery,modelCatalog:new ModelCatalogService(catalog, createModelNodeGrantValidator(async () => registry), async () => {})});
    server = app.listen(0,'127.0.0.1');
    await once(server,'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const sync = i => syncModelsOnce(pool,{origin,...nodes[i]},'client');
    const call = (path, i, body) => fetch(origin+'/internal/v1/model-distribution/'+path, {
      method:body?'POST':'GET', headers:{Authorization:'Bearer '+(nodes[i]?.token ?? 'invalid'),
        'Content-Type':'application/json'}, body:body && JSON.stringify(body)
    });
    const write = async (op, body) => {
      const res = await fetch(origin+'/api/model-catalog/demo/'+op, {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(op==='draft'?{reason:'synthetic draft',...body}:body)
      });
      assert.equal(res.status,200,await res.text());
    };
    const status = async () => {
      const response = await fetch(origin+'/api/model-catalog/delivery/status');
      assert.equal(response.status,200);
      const result = await response.json();
      assert.equal(result.lease_seconds,30);
      for (const item of result.items) {
        for (const key of ['acknowledged_at','lease_expires_at']) {
          if (item[key]!==null) assert.ok(Number.isFinite(Date.parse(item[key])),key+' must be ISO time');
        }
      }
      return result.items;
    };
    const active = i => readActiveModelSnapshot(pool,'client',nodes[i]);
    const registration = await fetch(origin+'/api/model-catalog/providers/demo/changes', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({
        revision:0,display_name:'Demo',credential_ref:'vault/test',enabled:true,
        reason:'register synthetic provider',affected_models:[]
      })
    });
    assert.equal(registration.status,200,await registration.text());
    await write('draft',{revision:0,model:{
      id:'demo',display_name:'测试',provider_id:'demo',upstream_model:'demo',
      credential_ref:'vault/test',provider_enabled:true,context_tokens:4096,output_tokens:256,
      thinking_levels:[],capabilities:['text'],pricing_ref:'price',guardrail_policy_ref:'policy',
      scopes:[{tenant_id:'a',configuration_ids:['config'],node_ids:['same','offline'],capabilities:['text']}]
    }});
    await write('publications',{revision:1,action:'publish',reason:'test'});
    let states = await status();
    assert.equal(states.length,2);
    assert.ok(states.every(s => s.state==='pending' && s.applied_sequence===null));
    const {event} = await (await call('latest',0)).json();
    const {event_id,sequence,digest} = event;
    const receipt = {event_id,sequence,digest};
    assert.equal(await sync(0),'applied');
    assert.ok(await active(0));
    assert.equal(await active(2),null);
    states = await status();
    assert.equal(states.find(s=>s.node_id==='same').state,'confirmed');
    assert.equal(states.find(s=>s.node_id==='offline').state,'pending');
    // SQL time travel avoids sleeps and proves receipts alone do not grant use.
    await pool.query("UPDATE platform_model_outbox SET lease_expires_at=now()-interval '1 second' WHERE node_id='same'");
    await pool.query("UPDATE client.client_model_snapshots SET lease_expires_at=now()-interval '1 second' WHERE node_id='same'");
    assert.equal((await status()).find(s=>s.node_id==='same').state,'expired');
    assert.equal(await active(0),null);
    // A fresh poller simulates process restart; persisted payload needs a renewed receipt.
    assert.equal(await sync(0),'unchanged');
    assert.ok(await active(0));
    assert.equal((await status()).find(s=>s.node_id==='same').state,'confirmed');
    const ack = await call('ack',0,receipt);
    assert.equal(ack.status,200);
    assert.ok(Date.parse((await ack.json()).lease_expires_at)>Date.now());
    for (const code of ['digest_conflict','invalid_snapshot','apply_failed']) {
      assert.equal((await call('failure',0,{...receipt,code})).status,200);
      const failed=(await status()).find(s=>s.node_id==='same');
      assert.equal(failed.state,'failed');
      assert.equal(failed.failure_code,code);
      await pool.query("UPDATE client.client_model_snapshots SET lease_expires_at=now()-interval '1 second' WHERE node_id='same'");
      assert.equal(await active(0),null);
      assert.equal(await sync(0),'unchanged');
      assert.equal((await active(0)).models[0].id,'demo');
    }
    assert.equal((await call('failure',0,{...receipt,code:'unknown'})).status,400);
    assert.equal((await call('failure',1,{...receipt,code:'apply_failed'})).status,409);
    assert.equal((await call('ack',0,{...receipt,digest:'0'.repeat(64)})).status,409);
    const leaseBefore = (await pool.query('SELECT lease_expires_at FROM platform_model_outbox WHERE event_id=$1',[receipt.event_id])).rows[0].lease_expires_at;
    for (const grant of [
      {model_id:'demo',configuration_ids:['other-config'],capabilities:['text']},
      {model_id:'demo',configuration_ids:['config'],capabilities:['image']},
    ]) {
      registry[0].model_grants=[grant];
      assert.equal((await call('snapshot/'+receipt.event_id,0)).status,404);
      assert.equal((await call('ack',0,receipt)).status,409);
      assert.deepEqual((await pool.query('SELECT lease_expires_at FROM platform_model_outbox WHERE event_id=$1',[receipt.event_id])).rows[0].lease_expires_at,leaseBefore);
    }
    registry[0].model_grants=[];
    await write('publications',{revision:2,action:'emergency_disable',reason:'stop'});
    assert.equal((await call('ack',0,receipt)).status,409);
    assert.equal((await call('failure',0,{...receipt,code:'apply_failed'})).status,409);
    assert.equal((await status()).find(s=>s.node_id==='same').state,'pending');
    assert.equal(await sync(0),'applied');
    assert.deepEqual((await active(0)).models,[]);
    assert.equal(await sync(2),'applied');
    assert.deepEqual((await active(2)).models,[]);
    states=await status();
    assert.ok(states.every(s=>s.state==='confirmed' && s.emergency));
    const disabledEvents = await Promise.all([0,2].map(async i =>
      (await (await call('latest',i)).json()).event));
    const deniedRestore=await fetch(origin+'/api/model-catalog/demo/rollback', {
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision:3,target_version:1,reason:'revoked authorization'})
    });
    assert.notEqual(deniedRestore.status,200);
    registry[0].model_grants=[{model_id:'demo',configuration_ids:['config'],capabilities:['text']}];
    await write('rollback',{revision:3,target_version:1,reason:'restore historical publication'});
    for (const [offset,i] of [0,2].entries()) {
      const restored = (await (await call('latest',i)).json()).event;
      assert.ok(BigInt(restored.sequence)>BigInt(disabledEvents[offset].sequence));
      assert.equal(await sync(i),'applied');
      assert.equal((await active(i)).models[0].id,'demo');
      const oldReceipt = (({event_id,sequence,digest}) => ({event_id,sequence,digest}))(disabledEvents[offset]);
      assert.equal((await call('snapshot/'+oldReceipt.event_id,i)).status,404);
      assert.equal((await call('ack',i,oldReceipt)).status,409);
      assert.equal(await sync(i),'unchanged');
      assert.equal((await active(i)).models[0].id,'demo');
      const persisted=(await pool.query('SELECT sequence::text FROM client.client_model_snapshots WHERE tenant_id=$1 AND node_id=$2',
        [nodes[i].tenant_id,nodes[i].node_id])).rows[0];
      assert.equal(persisted.sequence,restored.sequence);
    }
    assert.ok((await status()).every(s=>s.state==='confirmed' && !s.emergency));
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
});
