import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash,createHmac,randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Database } from '../../src/data/database.js';
import { migrateCaseSchema } from '../../src/data/cases/migrations.js';
import { PgModerationStore } from '../../src/data/security-audit/moderation.js';
import { PgModerationQuota } from '../../src/data/security-audit/provider-quota.js';
import { PgAuditStore } from '../../src/data/security-audit/repository.js';
import { importModerationProviderCharges } from '../../src/data/security-audit/provider-charges.js';
import { ModerationService } from '../../src/business/moderation/service.js';
import { SecurityAudit } from '../../src/business/security-audit/service.js';
import { AliyunActiveGuard, aliyunTextDetector } from '../../src/infrastructure/security-audit/aliyun-active.js';
import { AliyunScanReader } from '../../src/infrastructure/security-audit/aliyun.js';
import { caseListener } from '../../src/api/cases/archive-listener.js';
import { registerModeration } from '../../src/api/security-audit/moderation.js';
import { securityAuditAdmin } from '../../src/api/security-audit/admin.js';
import { moderationMonitorAdmin } from '../../src/api/security-audit/monitor.js';
import { ModerationMonitor } from '../../src/runtime/moderation-monitor.js';
import { readModerationProviderCharges } from '../../src/runtime/moderation-provider-charges.js';
import { directAuthorizationVariable } from '../../src/api/direct-authorization.js';
import { fullDataNetworkGuard } from '../helpers/full-data-seed.mjs';
import { temporaryPostgres } from '../helpers/postgres.mjs';

test('V1-15 offline rehearsal follows signed detection through Business audit, history and statement reconciliation', {timeout:20000}, async t => {
  const guard = fullDataNetworkGuard();
  const inheritedAuthorization = process.env[directAuthorizationVariable];
  delete process.env[directAuthorizationVariable];
  t.after(() => {
    if (inheritedAuthorization!==undefined) process.env[directAuthorizationVariable]=inheritedAuthorization;
    guard.release();
  });
  const pg = temporaryPostgres();
  const dbA = new Database(pg.config,'public','audit:offline-a');
  const dbB = new Database(pg.config,'public','audit:offline-b');
  const listeners = [];
  t.after(async () => {
    for (const server of listeners) {
      await new Promise(resolve => {server.close(resolve);server.closeAllConnections();});
    }
    await Promise.all([dbA.close(),dbB.close()]);
    pg.close();
  });
  await migrateCaseSchema(dbA);
  const account = 'synthetic-supplier-a', otherAccount = 'synthetic-supplier-b';
  const region = 'cn-shanghai', service = 'query_security_check_pro';
  await dbA.query(`INSERT INTO business_archive.moderation_provider_quotas
    (provider_account_id,region,service_code,lane,requests_per_second,concurrency,queue_capacity)
    SELECT $1,$2,scope,'realtime',100,1,0 FROM unnest(ARRAY['*',$3]::text[]) scope`,[account,region,service]);

  const firstEntered = Promise.withResolvers(), releaseFirst = Promise.withResolvers();
  const sent = [];
  // These replacement transports have no network fallback, including on an unexpected origin or action.
  const activeTransport = node => async (url,options) => {
    assert.equal(url,'https://green-cip.cn-shanghai.aliyuncs.com/');
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'error');
    const headers = new Headers(options.headers);
    assert.equal(headers.get('x-acs-action'),'MultiModalGuard');
    const signature = /^ACS3-HMAC-SHA256 Credential=SyntheticActive,SignedHeaders=([^,]+),Signature=([a-f0-9]{64})$/
      .exec(headers.get('authorization'));
    assert.ok(signature);
    const payloadHash = createHash('sha256').update(options.body).digest('hex');
    assert.equal(headers.get('x-acs-content-sha256'),payloadHash);
    const canonical = signature[1].split(';').map(key=>key+':'+headers.get(key)+'\n').join('');
    const requestHash = createHash('sha256').update(['POST','/','',canonical,signature[1],payloadHash].join('\n')).digest('hex');
    assert.equal(signature[2],createHmac('sha256','synthetic-active-secret')
      .update('ACS3-HMAC-SHA256\n'+requestHash).digest('hex'));
    const form = new URLSearchParams(options.body);
    assert.equal(form.get('Service'),service);
    const data = JSON.parse(form.get('ServiceParameters'));
    assert.match(data.dataId,/^[a-f0-9]{64}$/);
    sent.push({node,dataId:data.dataId,content:data.content});
    if (data.content==='first synthetic input') {
      firstEntered.resolve();
      await releaseFirst.promise;
      return Response.json({Code:200,RequestId:'supplier-request-a',
        Data:{DataId:data.dataId,Suggestion:'block',Detail:[
          {Level:'R3',Result:[{Label:'violence',Level:'R3'},{Label:'political_entity',Level:'R2'}]},
        ]}});
    }
    const fixtureIds = {'second synthetic input':'supplier-request-b','duplicate supplier response id':'supplier-request-a'};
    const requestId = fixtureIds[data.content];
    assert.ok(requestId,'unexpected fixture input');
    return Response.json({Code:200,RequestId:requestId,
      Data:{DataId:data.dataId,Suggestion:'pass',Detail:[{Level:'R0',Result:[]}]}});
  };

  const token = randomUUID();
  const startNode = async (db,node) => {
    const monitor = new ModerationMonitor(db,node);
    const guard = new AliyunActiveGuard({accountId:account,region,accessKeyId:'SyntheticActive',
      accessKeySecret:'synthetic-active-secret'},activeTransport(node),
    {quota:new PgModerationQuota(db),observeProvider:monitor.provider});
    const moderation = new ModerationService([{ref:'fixture-policy',mode:'enforce',version:'offline-1'}],
      aliyunTextDetector(guard,new Set()),new PgModerationStore(db));
    const listener = caseListener(token,async()=>assert.fail('unexpected archive event'),app =>
      registerModeration(app,moderation,async()=>{},monitor.request));
    listeners.push(listener);
    listener.listen(0,'127.0.0.1');
    await once(listener,'listening');
    const call = async body => {
      const reply = await fetch(`http://127.0.0.1:${listener.address().port}/internal/v1/inference-moderation`,{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
        headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body),
      });
      assert.equal(reply.status,200);
      return (await reply.json()).data;
    };
    return {call,monitor};
  };
  const a = await startNode(dbA,'audit:offline-a'), b = await startNode(dbB,'audit:offline-b');
  const input = {tenant_id:'tenant-a',account_id:'user-a',direction:'input',input_attribution:'current_user',
    model_id:'synthetic-model',model_version:'v1',policy_ref:'fixture-policy'};
  const first = {...input,request_id:'local-a',operation_id:'operation-a',text:'first synthetic input'};
  const running = a.call(first);
  try {
    await Promise.race([firstEntered.promise,running.then(()=>assert.fail('first request never reached provider transport'))]);
    const blocked = await b.call({...input,request_id:'separate-local-request',operation_id:'blocked-by-shared-quota',
      text:'request must never reach transport'});
    assert.equal(blocked.status,'unconfirmed');
    assert.equal(blocked.allowed,false);
    assert.equal(blocked.blocked_by_risk,false);
    assert.equal(sent.length,1);
  } finally {
    releaseFirst.resolve();
    await running;
  }
  const decision = await running;
  assert.equal(decision.status,'completed');
  assert.equal(decision.blocked_by_risk,true);
  assert.equal(decision.allowed,false);
  assert.equal((await b.call(first)).allowed,false,'idempotent active replays must not reach the supplier');
  const second = await b.call({...input,tenant_id:'tenant-b',account_id:'user-b',request_id:'local-b',
    operation_id:'operation-b',text:'second synthetic input'});
  assert.equal(second.allowed,true);
  assert.deepEqual(sent.map(call=>call.node),['audit:offline-a','audit:offline-b']);
  assert.notEqual(sent[0].dataId,sent[1].dataId);
  await Promise.all([a.monitor.flush(),b.monitor.flush()]);

  const at = new Date(Date.now()-180000).toISOString();
  const historyRows = [
    {RequestId:'supplier-request-a',AccountId:account,ServiceCode:service,DataId:sent[0].dataId,
      RequestTime:at,RiskLevel:'R3',Labels:'["violence","political_entity"]',Suggestion:'block',Content:'fixture history content'},
    {RequestId:'supplier-request-a',AccountId:otherAccount,ServiceCode:service,
      RequestTime:at,RiskLevel:'R1',Labels:'["other"]',Suggestion:'watch'},
    {RequestId:'unrelated-history-request',AccountId:account,ServiceCode:service,
      RequestTime:at,RiskLevel:'R1',Labels:'["other"]',Suggestion:'watch'},
  ];
  const windows = [];
  const history = new AliyunScanReader({ALIBABA_CLOUD_ACCESS_KEY_ID:'SyntheticHistory',
    ALIBABA_CLOUD_ACCESS_KEY_SECRET:'synthetic-read-only-secret'},async (url,options)=>{
    assert.equal(url,'https://green-cip.cn-shanghai.aliyuncs.com/?RegionId=cn-shanghai');
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'error');
    const form = new URLSearchParams(options.body);
    assert.equal(form.get('Action'),'GetScanResult');
    assert.equal(form.get('AccessKeyId'),'SyntheticHistory');
    const signature = form.get('Signature');
    form.delete('Signature');
    form.set('RegionId',region);
    const encode = value => encodeURIComponent(value).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
    const canonical = [...form.keys()].sort().map(key=>encode(key)+'='+encode(form.get(key))).join('&');
    assert.equal(signature,createHmac('sha1','synthetic-read-only-secret&')
      .update('POST&%2F&'+encode(canonical)).digest('base64'));
    const china = value => Date.parse(value.replace(' ','T')+'+08:00');
    const from = china(form.get('StartDate')), to = china(form.get('EndDate'));
    assert.ok(from<=Date.parse(at) && Date.parse(at)<to,'duplicate history must actually fall in both windows');
    windows.push([from,to]);
    return Response.json({Success:true,Code:200,RequestId:'history-api-receipt',
      Data:{Items:historyRows,TotalCount:historyRows.length}});
  });
  const audit = new SecurityAudit(new PgAuditStore(dbA),history);
  const root = {id:'fixture-root',role:'superadmin'};
  const tenantA = {id:'operator-a',role:'admin',tenant_id:'tenant-a'};
  const tenantB = {id:'operator-b',role:'admin',tenant_id:'tenant-b'};
  const auditRequest = (actor,method,path) => {
    const url = new URL('http://invalid.test/admin/v1/product/security-audit'+path);
    return securityAuditAdmin(audit,{actor,method,path:url.pathname,url});
  };
  await dbA.query("UPDATE business_archive.security_audit_settings SET start_at=now()-interval '20 minutes'");
  const firstSync = await auditRequest(root,'POST','/sync');
  const secondSync = await auditRequest(root,'POST','/sync');
  assert.equal(firstSync.processed,3);
  assert.equal(secondSync.processed,3);
  assert.equal(windows.length,2);

  const {rows:stored} = await dbA.query(`SELECT id,detection_request_id,tenant_id,provider_account_id,reconciled_to,raw
    FROM business_archive.security_audit_records`);
  const active = stored.find(row=>row.detection_request_id==='supplier-request-a'&&row.raw.source==='realtime_guardrail');
  const histories = stored.filter(row=>row.raw.source==='provider_history');
  assert.deepEqual(active.raw.routing_categories,['violence','political']);
  assert.equal(histories.length,3);
  assert.equal(histories.find(row=>row.provider_account_id===account&&row.detection_request_id==='supplier-request-a').reconciled_to,active.id);
  assert.equal(histories.find(row=>row.provider_account_id===otherAccount).reconciled_to,null);
  assert.equal(histories.find(row=>row.detection_request_id==='unrelated-history-request').reconciled_to,null);
  assert.equal((await auditRequest(root,'GET','/records?q=supplier-request-a')).total,2);
  assert.equal((await auditRequest(tenantA,'GET','/records?q=supplier-request-a')).total,1);
  assert.equal((await auditRequest(tenantB,'GET','/records?q=supplier-request-a')).total,0);
  assert.equal((await auditRequest(tenantB,'GET','/records?q=supplier-request-b')).total,1);
  const item = await auditRequest(tenantA,'GET','/records/'+active.id);
  assert.equal(item.risk_level,'R3');
  assert.equal(item.content,null);
  assert.deepEqual(JSON.parse(item.labels),["violence","political_entity"]);

  const monitorPath = '/admin/v1/product/security-audit/monitor';
  const monitor = actor => moderationMonitorAdmin({actor,method:'GET',url:new URL('http://invalid.test'+monitorPath)},days=>a.monitor.store.read(days));
  const before = await monitor(root);
  assert.deepEqual(before.billing,[]);
  const bill = {region,service_code:service,billed_at:at,statement_id:'synthetic-statement',currency:'CNY'};
  const statement = readModerationProviderCharges([
    {...bill,account_id:account,request_id:'supplier-request-a',line_id:'line-a',amount:'0.04'},
    {...bill,account_id:account,request_id:'supplier-request-b',line_id:'line-b',amount:'0.08'},
    {...bill,account_id:otherAccount,request_id:'supplier-request-a',line_id:'line-other',amount:'0.03'},
  ]);
  await importModerationProviderCharges(dbA,statement);
  await importModerationProviderCharges(dbB,statement);
  const result = await monitor(root);
  assert.deepEqual(result.providers.map(row=>[row.account_id,row.calls,row.errors,row.linked_detections]),[[account,2,0,2]]);
  assert.deepEqual(result.nodes.map(node=>node.metrics.requests),[1,3]);
  assert.deepEqual(result.billing.map(row=>[row.account_id,row.billed_calls,row.linked_calls,row.charge_lines,row.unit_cost]),[
    [account,2,2,2,'0.060000000'],[otherAccount,1,0,1,'0.030000000'],
  ]);
  assert.deepEqual(result.duplicates,[]);
  assert.deepEqual(result.charge_anomalies,[]);
  await assert.rejects(monitor(tenantA),{status:403,code:'permission_denied'});

  // An inconsistent provider may echo an existing upstream request ID on a different active operation.
  // Both tenant-owned records remain intact and the shared ID can no longer prove a history match.
  const repeatedId = await b.call({...input,tenant_id:'tenant-b',account_id:'user-b',
    request_id:'local-ambiguous',operation_id:'operation-ambiguous',text:'duplicate supplier response id'});
  assert.equal(repeatedId.allowed,true);
  await b.monitor.flush();
  const ambiguous = await monitor(root);
  assert.deepEqual(ambiguous.providers.map(row=>[row.account_id,row.calls,row.linked_detections]),[[account,3,1]]);
  const {rows:[unresolvedHistory]} = await dbA.query(`SELECT reconciled_to FROM business_archive.security_audit_records
    WHERE provider_account_id=$1 AND detection_request_id='supplier-request-a' AND raw->>'source'='provider_history'`,[account]);
  assert.equal(unresolvedHistory.reconciled_to,null);
  assert.equal((await auditRequest(tenantA,'GET','/records?q=supplier-request-a')).total,1);
  assert.equal((await auditRequest(tenantB,'GET','/records?q=supplier-request-a')).total,1);
  assert.equal(guard.blocked,0,'the rehearsal should not attempt external traffic');
});
