import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import pg from 'pg';
import {endpointFixture} from '../helpers/endpoint-fixture.mjs';
import {snapshotStore} from '../../src/data/model-sync.js';
import {upstreamFailures} from '../../src/business/inference/model-signals.js';
import {PgModelSignalRepository} from '../../src/data/repositories/model-signals.js';

async function isolatedDatabase() {
  const admin = new pg.Client({host:'127.0.0.1', database:'postgres'});
  await admin.connect();
  const database = 'm10_signals_' + randomUUID().replaceAll('-', '');
  try { await admin.query('CREATE DATABASE ' + database + ' TEMPLATE template0'); }
  catch (error) { await admin.end(); throw error; }
  return {config:{host:'127.0.0.1', database}, close:async()=>{
    try { await admin.query('DROP DATABASE ' + database); }
    finally { await admin.end(); }
  }};
}

test('M10 real repository and Client list isolate recent text turns by account tenant', async t => {
  assert.ok(!process.env.XYUNO_ENDPOINT_DATA_SEED && !process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE && !process.env.XYUNO_TEST_CASE_ARCHIVE);
  const previous = process.env.XYUNO_SPLIT_ENDPOINTS;
  process.env.XYUNO_SPLIT_ENDPOINTS = '1';
  t.after(()=>{if(previous===undefined) delete process.env.XYUNO_SPLIT_ENDPOINTS; else process.env.XYUNO_SPLIT_ENDPOINTS=previous;});
  const fixture = await endpointFixture(t, 'm10_signals', {createTestDatabase:isolatedDatabase, separateAdminDatabase:true});
  const alice = (await fixture.account('alice')).account_id;
  const carol = (await fixture.account('carol')).account_id;
  async function samples(account, count, {status='completed', code=null, kind='turn', age=0, audio=false}={}) {
    await fixture.db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,error,updated_at)
      SELECT $1 || n, $2, $1 || n, $3, 'm10', $4::jsonb, $5, $6::jsonb, now()-($7::int * interval '1 minute') FROM generate_series(1,$8::int) n`,
    [randomUUID(), account, kind, JSON.stringify({conversation:{model:'qwen3.7-plus'},audio_input:audio}),status,code?JSON.stringify({code}):null,age,count]);
  }
  await samples(alice,101);
  await samples(carol,101,{status:'failed',code:'provider_http_error'});
  for (const options of [
    {age:11}, {kind:'inner_os'}, {audio:true},
    {code:'moderation_rejected'}, {code:'rate_limited'}, {code:'permission_denied'},
  ]) await samples(alice,150,{status:'failed',code:'provider_http_error',...options});
  const repository = new PgModelSignalRepository(fixture.db, upstreamFailures);
  assert.deepEqual(await repository.aggregate('tenant-a'),[{model:'qwen3.7-plus',total:101,failures:0,timeout_count:0,rate_limited_count:0,fault_count:0}]);
  assert.deepEqual(await repository.aggregate('tenant-b'),[{model:'qwen3.7-plus',total:101,failures:101,timeout_count:0,rate_limited_count:0,fault_count:101}]);
  assert.deepEqual(await repository.aggregate('tenant-missing'),[]);
  for (const [actor,expected] of [['alice','流畅'],['carol','故障']]) {
    const result = await fixture.call('GET','/api/v1/models',undefined,{actor});
    assert.equal(result.items.find(row=>row.id==='qwen3.7-plus').signal,expected);
  }
});

for (const unreadable of [false,true]) test(`M10 Admin trusted target forwards to Client database (${unreadable?'unreadable':'healthy'})`, async t => {
  assert.ok(!process.env.XYUNO_ENDPOINT_DATA_SEED && !process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE && !process.env.XYUNO_TEST_CASE_ARCHIVE);
  const previous=process.env.XYUNO_SPLIT_ENDPOINTS;
  process.env.XYUNO_SPLIT_ENDPOINTS='1';
  t.after(()=>{if(previous===undefined) delete process.env.XYUNO_SPLIT_ENDPOINTS; else process.env.XYUNO_SPLIT_ENDPOINTS=previous;});
  const f=await endpointFixture(t, unreadable?'m10_signal_error':'m10_signal_admin', {
    createTestDatabase:isolatedDatabase,separateAdminDatabase:true,
    modelSync:{target:{tenant_id:'tenant-a',node_id:'signals'},start:()=>async()=>{}},
  });
  // Initialize the real Client snapshot store normally prepared by the poller.
  await snapshotStore(f.db.pool, f.db.schema, {tenant_id:'tenant-a',node_id:'signals'});
  for (const [actor,status] of [['alice','completed'],['carol','failed']]) {
    const owner=(await f.account(actor)).account_id;
    await f.db.query(`INSERT INTO generation_jobs(id,account_id,request_id,kind,fingerprint,input,status,error)
      SELECT $1||n,$2,$1||n,'turn','m10','{"conversation":{"model":"qwen3.7-plus"}}'::jsonb,$3,'{"code":"provider_http_error"}'::jsonb FROM generate_series(1,101) n`,[randomUUID(),owner,status]);
  }
  // Business Admin owns an empty database; a successful aggregate must come
  // through its authenticated review peer to the Client's business database.
  assert.equal((await f.adminServer.business.db.query("SELECT count(*)::int n FROM pg_catalog.pg_tables WHERE schemaname NOT LIKE 'pg_%' AND schemaname<>'information_schema'")).rows[0].n,0);
  if(unreadable) await f.db.query('ALTER TABLE generation_jobs RENAME TO m10_hidden_generation_jobs');
  try {
    const response=await f.call('GET','/admin/v1/product/prices?tenant_id=tenant-b',undefined,{actor:'root'});
    const signal=response.model_signals['qwen3.7-plus'];
    assert.equal(signal.signal,unreadable?'暂无数据':'流畅');
    assert.equal(signal.total,unreadable?null:101);
    assert.equal(signal.failures,unreadable?null:0);
    assert.deepEqual(Object.keys(response.model_signals),['qwen3.7-plus']);
  } finally {
    if(unreadable) await f.db.query('ALTER TABLE m10_hidden_generation_jobs RENAME TO generation_jobs');
  }
  await f.call('GET','/admin/v1/product/prices',undefined,{actor:'dealer',status:403,code:'permission_denied'});
});
