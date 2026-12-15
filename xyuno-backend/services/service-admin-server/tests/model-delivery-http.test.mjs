// Run with node --import tsx --test tests/model-delivery-http.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveProviderBindings } from '../../xinyuzhou-api/src/runtime/model-provider-bindings.ts';
import { once } from 'node:events';
import pg from 'pg';
import { createManagementApp } from '../src/api/app.ts';
import { ModelCatalogService } from '../src/business/model-catalog.ts';
import { ModelDelivery, createModelNodeGrantValidator } from '../src/business/model-delivery.ts';
import { PgModelCatalogStore } from '../src/data/model-catalog.ts';
import { PgModelDelivery } from '../src/data/model-delivery.ts';
import { syncModelsOnce } from '../../xinyuzhou-api/src/runtime/model-sync.ts';

test('Platform to Client over HTTP: grants, lost receipt, emergency removal and offline catch-up', async t => {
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
      {clean:v=>v}, {modelDelivery:delivery,modelCatalog:new ModelCatalogService(catalog, createModelNodeGrantValidator(async () => registry), async () => {})});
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
    assert.equal((await call('latest',9)).status,401);
    assert.equal(await sync(0),'empty');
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
    const {event} = await (await call('latest',0)).json();
    const path = 'snapshot/'+event.event_id;
    const {event_id,sequence,digest} = event;
    const receipt = {event_id,sequence,digest};
    assert.equal(await sync(1),'empty');
    assert.equal((await call(path,1)).status,404);
    assert.equal((await call('ack',1,receipt)).status,409);
    assert.equal((await call('ack',0,{...receipt,digest:'0'.repeat(64)})).status,409);
    const current = async () => (await pool.query("SELECT * FROM client.client_model_snapshots WHERE tenant_id='a' AND node_id='same'")).rows[0];
    await pool.query('ALTER TABLE platform_model_outbox ADD CONSTRAINT block_ack CHECK (acknowledged_at IS NULL)');
    await assert.rejects(sync(0));
    const first = await current();
    assert.equal(first.acked,false);
    assert.equal(JSON.parse(first.payload).models[0].id,'demo');
    await pool.query('ALTER TABLE platform_model_outbox DROP CONSTRAINT block_ack');
    assert.equal(await sync(0),'unchanged');
    assert.equal((await current()).acked,true);
    const bindingsDir = await mkdtemp(join(tmpdir(), 'delivery-bindings-'));
    try {
      const bindingsPath = join(bindingsDir, 'bindings.json');
      const snapshot = JSON.parse((await current()).payload);
      assert.doesNotMatch(JSON.stringify(snapshot), /credential_ref|vault\/test|synthetic-secret/);
      const binding = {provider_id:'demo',credential_ref:'vault/test',provider_revision:1,base_url:'https://synthetic.example/v1'};
      const providers = async ids => {
        assert.deepEqual(ids,['demo']);
        return [{id:'demo',revision:1,base_url:binding.base_url,credential:'encrypted-synthetic'}];
      };
      const resolve = () => resolveProviderBindings(snapshot, providers, value => {
        assert.equal(value,'encrypted-synthetic');
        return 'synthetic-secret';
      }, bindingsPath);
      await writeFile(bindingsPath,JSON.stringify([binding]),{mode:0o600});
      assert.equal((await resolve()).models[0].id,'demo');
      await writeFile(bindingsPath,JSON.stringify([{...binding,credential_ref:'vault/changed'}]));
      assert.deepEqual((await resolve()).models,[]);
      await writeFile(bindingsPath,JSON.stringify([binding]));
      assert.equal((await resolve()).models[0].id,'demo');
    } finally {
      await rm(bindingsDir,{recursive:true,force:true});
    }

    assert.deepEqual((await current()).applied_at,first.applied_at);
    assert.equal((await call('ack',0,receipt)).status,200);
    await write('publications',{revision:2,action:'emergency_disable',reason:'stop'});
    assert.equal((await call(path,0)).status,404);
    assert.equal((await call('ack',0,receipt)).status,409);
    assert.equal(await sync(0),'applied');
    assert.deepEqual(JSON.parse((await current()).payload).models,[]);
    assert.equal(await sync(2),'applied');
    const rows = (await pool.query('SELECT * FROM client.client_model_snapshots')).rows;
    assert.equal(rows.length,2);
    assert.ok(rows.every(r => r.acked && JSON.parse(r.payload).models.length===0));
    assert.equal((await pool.query('SELECT * FROM platform_model_outbox WHERE emergency AND acknowledged_at IS NOT NULL')).rowCount,2);
    registry.pop();
    assert.equal((await call('latest',2)).status,401);
    registry.push(registry[0]);
    assert.equal((await call('latest',0)).status,503);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
  }
});
