import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Database } from '../../src/data/database.js';
import { migrateCaseSchema } from '../../src/data/cases/migrations.js';
import { ModerationMonitor } from '../../src/runtime/moderation-monitor.js';
import { moderationMonitorAdmin } from '../../src/api/security-audit/monitor.js';
import { importModerationProviderCharges } from '../../src/data/security-audit/provider-charges.js';
import { readModerationProviderCharges } from '../../src/runtime/moderation-provider-charges.js';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('moderation monitoring snapshots and statement reconciliation use isolated PostgreSQL', async t => {
  const postgres = temporaryPostgres();
  const a = new Database(postgres.config,'public','audit:node-a');
  const b = new Database(postgres.config,'public','audit:node-b');
  t.after(async () => { await Promise.all([a.close(),b.close()]); postgres.close(); });
  await migrateCaseSchema(a);
  const first = new ModerationMonitor(a,'audit:node-a');
  const second = new ModerationMonitor(b,'audit:node-b');
  first.request(10,false);
  first.request(190,true);
  first.retry();
  first.workerFailure();
  second.request(20,false);

  const call = {account_id:'supplier-a',region:'cn-shanghai',service_code:'query_security_check_pro',
    lane:'realtime',action:'MultiModalGuard',data_id:'shared-id',duration_ms:20};
  first.provider({...call,request_id:'request-a'});
  second.provider({...call,request_id:'request-b',failure_reason:'moderation_upstream_failed'});
  second.provider({...call,account_id:'supplier-b',request_id:'request-c'});
  second.provider({...call,data_id:undefined,request_id:'request-poll',action:'MultiModalGuardAsyncResult'});
  await Promise.all([first.flush(),second.flush()]);

  await a.query(`INSERT INTO business_archive.frozen_moderation_jobs
    (id,case_id,attempt_id,tenant_id,source_version,policy,created_at)
    VALUES('job','case','attempt','tenant-a',1,'{}',clock_timestamp()-interval '20 seconds')`);
  await a.query(`INSERT INTO business_archive.security_audit_records
    (id,detection_request_id,service_code,request_time,labels,raw,tenant_id,provider_account_id)
    VALUES ('detected','request-a','query_security_check_pro',now(),'[]',
      '{"provider":"aliyun_green","provider_region":"cn-shanghai","provider_request_id":"request-a","status":"detected"}','tenant-a','supplier-a')`);
  const locked = await a.connect();
  await locked.query('BEGIN');
  await locked.query('SELECT pg_advisory_xact_lock(92677)');
  const waiting = b.query('SELECT pg_advisory_xact_lock(92677)');
  let before;
  try {
    for (let i=0;i<40;i++) {
      before = await first.store.read();
      if (before.nodes[1].lock_waiting) break;
      await delay(10);
    }
    assert.deepEqual(before.nodes.map(row=>[row.node_id,row.metrics.requests,row.metrics.request_failures,
      row.metrics.request_p95_ms,row.metrics.request_p99_ms,row.metrics.retries,row.metrics.worker_failures]),[
      ['audit:node-a',2,1,200,200,1,1],['audit:node-b',1,0,20,20,0,0],
    ]);
    assert.equal(before.nodes[1].lock_waiting,1);
    assert.ok(before.nodes[1].lock_wait_max_ms>=0);
    assert.equal(before.queue.depth,1);
    assert.ok(before.queue.oldest_seconds>=20);
    assert.equal(before.providers[0].linked_detections,1);
    assert.equal(before.providers[0].calls,3);
    assert.equal(before.providers[0].errors,1);
    assert.equal(before.providers[0].polls,1);
    assert.equal(before.providers[0].p95_ms,20);
    assert.deepEqual(before.duplicates[0].provider_request_ids,['request-a','request-b']);
    assert.deepEqual(before.billing,[]);
  } finally {
    await locked.query('ROLLBACK');
    locked.release();
    await waiting;
  }

  const allConnections = await Promise.all(Array.from({length:4},()=>b.connect()));
  const queued = b.query('SELECT 1');
  assert.equal(b.pool.waitingCount,1);
  await delay(25);
  allConnections.forEach(client=>client.release());
  await queued;
  await second.flush();
  const pool = (await first.store.read()).nodes[1].metrics;
  assert.ok(pool.pool_acquisitions>=6);
  assert.ok(pool.pool_wait_p95_ms>=20);

  const charge = {account_id:call.account_id,region:call.region,service_code:call.service_code,
    billed_at:new Date(Date.now()-1000).toISOString(),statement_id:'statement-a',currency:'CNY',amount:'0.040000000'};
  const items = readModerationProviderCharges([
    {...charge,request_id:'request-a',line_id:'line-1'},
    {...charge,request_id:'request-a',line_id:'line-2'},
    {...charge,request_id:'request-b',line_id:'line-3'},
    {...charge,request_id:'unmatched',line_id:'line-4',currency:'USD',amount:'0.020000000'},
  ]);
  await importModerationProviderCharges(a,items);
  await importModerationProviderCharges(a,items);
  await importModerationProviderCharges(a,[{...items[0],line_id:"older-line",
    billed_at:new Date(Date.now()-3*86400000).toISOString()}]);
  await assert.rejects(importModerationProviderCharges(a,[{...items[0],amount:'1'}]),/provider_statement_line_conflict/);
  assert.throws(()=>readModerationProviderCharges([items[0],items[0]]),/duplicate_statement_line/);
  const result = await first.store.read();
  assert.deepEqual(result.billing.map(({currency,billed_calls,linked_calls,charge_lines,unit_cost})=>
    [currency,billed_calls,linked_calls,charge_lines,unit_cost]),
    [['CNY',2,2,3,'0.060000000'],['USD',1,0,1,'0.020000000']]);
  assert.equal(result.charge_anomalies[0].request_id,'request-a');
  assert.deepEqual(result.charge_anomalies[0].lines.map(row=>row.line_id),['line-1','line-2']);
  assert.equal(result.repeat_charges[0].data_id,'shared-id');
  assert.equal(result.repeat_charges[0].billed_calls,2);

  const request = {method:'GET',url:new URL('http://local/admin/v1/product/security-audit/monitor')};
  const route = actor => moderationMonitorAdmin({...request,actor},days=>first.store.read(days));
  await assert.rejects(route({id:'dealer',role:'dealer',tenant_id:'tenant-a'}),{status:403,code:'permission_denied'});
  const root = await route({id:'root',role:'superadmin'});
  assert.equal(root.billing.length,2);
  const expanded = await moderationMonitorAdmin({...request,actor:{id:"root",role:"superadmin"},
    url:new URL(request.url+"?provider_days=7")},days=>first.store.read(days));
  assert.equal(expanded.billing[0].charge_lines,4);
  await assert.rejects(moderationMonitorAdmin({...request,actor:{id:"root",role:"superadmin"},
    url:new URL(request.url+"?tenant_id=tenant-b")},days=>first.store.read(days)),{status:400,code:"invalid_query"});
});

test('Business HTTP collects moderation traffic and restricts the monitoring endpoint to platform operators', {timeout:15000}, async t => {
  const { endpointFixture } = await import('../helpers/endpoint-fixture.mjs');
  assert.equal(process.env.XYUNO_SPLIT_ENDPOINTS,'1','Run with XYUNO_SPLIT_ENDPOINTS=1');
  const f = await endpointFixture(t,'moderation-monitor',{caseArchive:true,separateAdminDatabase:true});
  const path = '/admin/v1/product/security-audit/monitor';
  const day = await f.call('GET',path,undefined,{actor:'root'});
  assert.ok(Array.isArray(day.nodes));
  await f.call('GET',path,undefined,{actor:'dealer',status:403,code:'permission_denied'});
  const response = await fetch(f.archiveOrigin+'/internal/v1/inference-moderation',{
    method:'POST',
    headers:{authorization:'Bearer '+f.archivePeer.token,'content-type':'application/json'},
    body:'{}',
  });
  assert.equal(response.status,400);
  for (let i=0;i<90;i++) {
    const result = await f.call('GET',path,undefined,{actor:'root'});
    if (result.nodes.some(node=>node.metrics.requests===1 && node.metrics.request_failures===1)) return;
    await delay(100);
  }
  assert.fail('Business admin did not publish its HTTP request snapshot');
});

test('only dispatched Aliyun operations enter supplier reconciliation', async () => {
  const { AliyunActiveGuard } = await import('../../src/infrastructure/security-audit/aliyun-active.js');
  let quotaStatus = 'unconfigured', transportCalls = 0;
  const observed = [];
  const guard = new AliyunActiveGuard({region:'cn-shanghai',accountId:'supplier-a',
    accessKeyId:'TestOnly',accessKeySecret:'test-only'},async (_url,options) => {
    transportCalls++;
    const serviceParams = JSON.parse(new URLSearchParams(options.body).get('ServiceParameters'));
    assert.match(serviceParams.dataId,/^[a-f0-9]{64}$/);
    if (transportCalls===2) return Response.json({Code:429,RequestId:'provider-b'},{status:429});
    return Response.json({Code:200,RequestId:'provider-a',
      Data:{DataId:serviceParams.dataId,Suggestion:'pass',Detail:[{Level:'R0',Result:[]}]}});
  },{
    quota:{claim:async()=>quotaStatus,finish:async()=>{}},
    observeProvider:entry=>observed.push(entry),
  });
  const check = () => guard.check({dataId:'opaque-operation',serviceCode:'query_security_check_pro',content:{text:'fixture'}});
  await check();
  assert.equal(observed.length,0);
  assert.equal(transportCalls,0);
  quotaStatus='admitted';
  await check();
  await check();
  assert.equal(transportCalls,2);
  assert.deepEqual(observed.map(({request_id,lane,failure_reason})=>[request_id,lane,failure_reason]),[
    ['provider-a','realtime',undefined],['provider-b','realtime','moderation_rate_limited'],
  ]);
  assert.equal(observed[0].data_id,observed[1].data_id);
  assert.notEqual(observed[0].data_id,'opaque-operation');
  assert.equal('content' in observed[0],false);
});
