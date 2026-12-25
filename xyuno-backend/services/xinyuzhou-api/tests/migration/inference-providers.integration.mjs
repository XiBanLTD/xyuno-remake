import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {createXinyuzhouServer} from '../../src/runtime/server.js';
const createAppServer=options=>createXinyuzhouServer({config:{postgres:options.postgres,upstream:options.upstream,management:options.management||options.upstream,credentialFile:options.credentialFile,legacyMode:'none',browserSession:options.browserSession},schema:options.businessSchema,inference:options.inference,assetStorage:null});
import {localPilotDatabase} from '../helpers/local-pilot-database.mjs';
import {temporaryPostgres} from '../helpers/postgres.mjs';
import { Database } from '../../src/runtime/legacy-database.js';
import { serviceCredential } from '../../src/infrastructure/inference/credentials.js';
import { ModelRegistry } from '../../src/runtime/inference-models.js';
import { LingxinInference } from '../../src/runtime/inference-gateway.js';
import { HttpProviderInference } from '../../src/runtime/inference-provider.js';
import { IdentityService } from '../../src/runtime/legacy-auth.js';

const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${server.address().port}`),
    ),
  );
const close = async (server) => {
  clearInterval(server.business?.product.dashboardSampler);
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  await server.businessClosed;
};

test('provider management, APP policy, grants, task persistence and unknown-result recovery', async (t) => {
  const postgres=process.env.XYUNO_PILOT_LOCAL_PG==='1'?await localPilotDatabase():temporaryPostgres();
  const config = postgres.config,
    schema = 'provider_test_' + randomUUID().replaceAll('-', '');
  const pgAdmin = new pg.Pool(
    typeof config === 'string' ? { connectionString: config } : config,
  );
  const directory = mkdtempSync(join(tmpdir(), 'webapp2-provider-'));
  const requests = [],
    reservations = new Map();
  const held = new Map();
  let active = 0,
    peak = 0;
  let finishFailure = false,
    reservationFailure = false;
  const fixture = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const reply = (data, status = 200) => {
      res.writeHead(status);
      res.end(JSON.stringify(data));
    };
    const token = req.headers.authorization?.slice(7),
      rid = req.headers['idempotency-key'];
    if (req.url === '/api/bootstrap')
      return reply({
        principal: token === 'mk-superadmin-test'
          ? { id: 'admin', role: 'superadmin' }
          : token === 'mk-dealer-test'
            ? { id: 'dealer-operator', role: 'dealer', tenant_id: 'tenant' }
            : { id: 'admin', role: 'admin' },
      });
    if (req.url === '/gateway/v1/identity')
      return reply({
        tenant_id: token === 'sk-other-test' ? 'other' : 'tenant',
        user_id: token === 'sk-alice.test' ? 'sk-alice-test' : token,
        application_id: 'app-fixture', token_id: token,
        scopes: ['chat:text', 'history:read', 'history:write'],
      });
    if (req.url === '/gateway/v1/configurations')
      return reply({
        default: 'cfg-test',
        data: [{ id: 'cfg-test', available: true, application_characters: 8 }],
      });
    if (req.url === '/gateway/v1/capabilities')
      return reply({
        models: ['qwen3.7-plus'],
        audio_input: false,
        audio_output: false,
      });
    if (req.url === '/gateway/v1/webapp/consent')
      return reply({ accepted: true, version: 'test' });
    if (req.url === '/internal/v1/execution-policy')
      return reply({
        configuration_id: 'cfg-test',
        application_id: 'app-test',
        policy_hash: 'APP-policy',
        messages: [{ role: 'system', content: 'APP固定规则' }],
      });
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    if (req.url === '/internal/v1/external/reserve') {
      if (reservationFailure)
        return reply({ error: { code: 'concurrency_exceeded' } }, 429);
      assert.match(req.headers['x-xinban-service-token'], /^[a-f0-9]{64}$/);
      const replay = reservations.has(rid);
      if (!replay)
        reservations.set(rid, { status: 'running', request_id: rid });
      return reply({ replay, request: reservations.get(rid) });
    }
    if (req.url === '/internal/v1/external/heartbeat')
      return reply(reservations.get(rid));
    if (req.url === '/internal/v1/external/finish') {
      if (finishFailure)
        return reply(
          { error: { code: 'gateway_temporarily_unavailable' } },
          503,
        );
      const state = reservations.get(rid);
      Object.assign(state, {
        usage: body.usage,
        status: body.error_code ? 'failed' : 'completed',
        error: body.error_code ? { code: body.error_code } : null,
      });
      return reply(state);
    }
    if (req.url === '/v1/chat/completions') {
      assert.equal(token, 'provider-secret-for-test');
      requests.push(body);
      active++;
      peak = Math.max(peak, active);
      let counted = true;
      const released = () => {
        if (counted) {
          counted = false;
          active--;
        }
      };
      res.once('close', released);
      res.once('finish', released);
      const last = body.messages.at(-1).content;
      if (last === 'rejected with usage') { res.setHeader('x-request-id', 'supplier-request-' + requests.length); return reply({error:{message:'rejected'},usage:{prompt_tokens:8,completion_tokens:0}},400); }
      if (last === 'network unknown') return res.destroy();
      res.setHeader('x-request-id', 'supplier-request-' + requests.length);
      if (last === 'truncated json') return res.end('{');
      const complete = () =>
        reply({
          id: 'chatcmpl-response-' + requests.length,
          choices: [
            {
              message: last === 'missing text' ? { role: 'assistant' }
                : { role: 'assistant', content: ['empty result', 'empty truncated'].includes(last) ? '' : '标准模型回复' },
              finish_reason: ['length limit', 'empty truncated'].includes(last) ? 'length' : 'stop',
            },
          ],
          usage: last === 'counts without total'
            ? {prompt_tokens: 20, completion_tokens: 6, prompt_tokens_details: {cached_tokens: 5}}
            : { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 },
        });
      if (last.startsWith('hold:')) {
        held.set(last, complete);
        return;
      }
      return complete();
    }
    return reply({}, 404);
  });
  const upstream = await listen(fixture),
    credentialFile = join(directory, 'service.token');
  const browserSession = { publicOrigin: '' };
  const app = createAppServer({
    database: join(directory, 'workspace.sqlite'),
    postgres: config,
    businessSchema: schema,
    upstream,
    management: upstream,
    credentialFile,
    browserSession,
  });
  const base = await listen(app),
    db = new Database(config, schema);
  browserSession.publicOrigin = base;
  const secondDb = new Database(config, schema);
  t.after(async () => {
    await close(app);
    await close(fixture);
    await db.close();
    await secondDb.close();
    await pgAdmin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pgAdmin.end();
    await postgres.close();
    rmSync(directory, { recursive: true, force: true });
  });
  async function call(
    path,
    body,
    token = 'sk-alice-test',
    method = body === undefined ? 'GET' : 'POST',
    requestId = randomUUID(),
  ) {
    const response = await fetch(base + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'Idempotency-Key': requestId,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  const adminPath = '/admin/v1';
  assert.equal((await call(adminPath + '/providers')).status, 403);
  const provider = await call(
    adminPath + '/providers',
    {
      name: '本地验收',
      base_url: upstream + '/v1',
      api_key: 'provider-secret-for-test',
    },
    'mk-superadmin-test',
  );
  assert.equal(provider.status, 200, JSON.stringify(provider.body));
  assert.equal(provider.body.has_credential, true);
  assert.equal(
    JSON.stringify(provider.body).includes('provider-secret'),
    false,
  );
  assert.equal((await call(adminPath + '/procurement', {id:'qwen-audit-fixture',name:'审计测试',vendor:'qwen',unit:'CNY',threshold:'0'}, 'mk-superadmin-test')).status,200);
  assert.equal((await call(adminPath + '/procurement/qwen-audit-fixture/connections', {provider_id:provider.body.id}, 'mk-superadmin-test')).status,200);
  const routeBody = {
    id: 'standard-text',
    provider_id: provider.body.id,
    upstream_model: 'upstream-real-name',
    context_tokens: 32000,
    output_tokens: 2048,
    output_parameter: 'max_completion_tokens',
    allowed_tenants: ['tenant'],
    allowed_configurations: ['cfg-test'],
  };
  assert.equal(
    (await call(adminPath + '/models', routeBody, 'mk-superadmin-test')).status,
    200,
  );
  assert.equal(
    (await call(adminPath + '/models', routeBody, 'mk-superadmin-test')).status,
    409,
  );
  assert.deepEqual(
    (await call('/api/v1/models')).body.items.map((m) => m.id),
    ['qwen3.7-plus', 'standard-text'],
  );
  assert.deepEqual(
    (await call('/api/v1/models', undefined, 'sk-other-test')).body.items.map(
      (m) => m.id,
    ),
    ['qwen3.7-plus'],
  );
  const capabilityList = await call(adminPath + '/capabilities', undefined, 'mk-superadmin-test');
  assert.ok(capabilityList.body.defaults['conversation.turn']);
  const disabledCapability = await call(
    adminPath + '/capabilities',
    { capability_id: 'work.create', tenant_id: 'tenant', enabled: false, state: 'deferred' },
    'mk-superadmin-test',
  );
  assert.equal(disabledCapability.status, 200, JSON.stringify(disabledCapability.body));
  const dealerCapabilities = await call(adminPath + '/capabilities', undefined, 'mk-dealer-test');
  assert.equal(dealerCapabilities.status, 200, JSON.stringify(dealerCapabilities.body));
  assert.ok(dealerCapabilities.body.items.every((item) => item.tenant_id === 'tenant'));
  const disabledView = await call('/api/v1/capabilities');
  assert.equal(disabledView.body.v1023.capabilities['work.create'].enabled, false);
  assert.equal(
    (await call('/api/v1/works', { kind: 'character', name: '被能力关闭的作品', content: {} })).status,
    403,
  );
  const restoredCapability = await call(
    adminPath + '/capabilities/' + disabledCapability.body.id,
    { revision: disabledCapability.body.revision, enabled: true, state: 'enabled' },
    'mk-superadmin-test',
    'PATCH',
  );
  assert.equal(restoredCapability.status, 200, JSON.stringify(restoredCapability.body));
  const work = (
    await call('/api/v1/works', {
      kind: 'character',
      name: '旅行者',
      content: { identity: '只讨论旅行' },
    })
  ).body;
  const conversation = (
    await call('/api/v1/conversations', {
      work_id: work.id,
      model: 'standard-text',
    })
  ).body;
  const task = (
    await call(`/api/v1/conversations/${conversation.id}/turns`, {
      expected_revision: 0,
      input: { text: '你好' },
    })
  ).body;
  assert.ok(['queued','running','completed'].includes(task.task_status), 'the worker can start before the accepted response is read');
  assert.equal(task.action, 'conversation.turn');
  let completed;
  for (let i = 0; i < 100; i++) {
    completed = (await call('/api/v1/tasks/' + task.id)).body;
    if (['completed', 'failed'].includes(completed.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(completed.status, 'completed', JSON.stringify(completed));
  assert.equal(completed.task_status, 'completed');
  assert.equal(completed.action, 'conversation.turn');
  const adminTasks = await call(adminPath + '/tasks', undefined, 'mk-superadmin-test');
  assert.ok(adminTasks.body.items.some((item) => item.id === task.id && item.task_status === 'completed'));
  const adminActions = await call(adminPath + '/actions', undefined, 'mk-superadmin-test');
  assert.ok(adminActions.body.items.some((item) => item.task_id === task.id && item.status === 'completed'));
  assert.equal(requests.length, 1);
  const auditPath='/admin/v1/product/security-audit-links';
  const auditInput={bailian_request_ids:['supplier-request-1']};
  const linked=await call(auditPath,auditInput,'mk-superadmin-test');
  assert.equal(linked.status,200,JSON.stringify(linked.body));
  assert.equal(linked.body.items.length,1);
  assert.equal(linked.body.items[0].conversation_id,conversation.id);
  assert.equal(linked.body.items[0].card_id,work.id);
  assert.equal(linked.body.items[0].tenant_id,'tenant');
  assert.equal(linked.body.items[0].evidence.job_id,task.id);
  assert.equal(linked.body.items[0].evidence.supplier_response_id,'chatcmpl-response-1');
  assert.equal((await call(auditPath,auditInput,'mk-dealer-test')).status,403);
  assert.equal((await call(auditPath,{bailian_request_ids:[]},'mk-superadmin-test')).status,400);
  assert.deepEqual((await call(auditPath,{bailian_request_ids:['chatcmpl-response-1']},'mk-superadmin-test')).body.items,[]);

  assert.equal(requests[0].model, 'upstream-real-name');
  assert.equal(requests[0].max_completion_tokens, 2048);
  assert.equal(requests[0].messages[0].content, 'APP固定规则');
  assert.match(JSON.stringify(requests[0].messages), /只讨论旅行/);
  const messages = (
    await call(`/api/v1/conversations/${conversation.id}/messages`)
  ).body;
  assert.equal(messages.items.at(-1).content, '标准模型回复');
  const accounting = (
    await call(`/api/v1/conversations/${conversation.id}/context`)
  ).body.accounting;
  assert.equal(accounting.unit, 'estimated_tokens');
  assert.ok(accounting.application > 0);
  const rawResponse = await call('/v1/chat/completions', {
    model: 'standard-text',
    messages: [{ role: 'user', content: '普通 API 调用' }],
    stream: false,
  });
  assert.equal(rawResponse.status, 200, JSON.stringify(rawResponse.body));
  assert.equal(rawResponse.body.object, 'chat.completion');
  assert.deepEqual(rawResponse.body.usage, {
    prompt_tokens: 20,
    completion_tokens: 6,
    total_tokens: 26,
  });
  assert.equal(
    JSON.stringify(requests.at(-1)).includes('只讨论旅行'),
    false,
    'raw API never injects private conversation',
  );
  assert.equal(
    requests.at(-1).messages.length,
    2,
    'only APP policy plus supplied input',
  );
  const apiActions = await call(adminPath + '/actions?action=api.chat.completions', undefined, 'mk-superadmin-test');
  assert.ok(apiActions.body.items.some((item) => item.action === 'api.chat.completions' && item.status === 'completed'));
  const rawPolicy = await call(
    adminPath + '/capabilities',
    { capability_id: 'api.chat.completions', tenant_id: 'tenant', enabled: false, state: 'deferred' },
    'mk-superadmin-test',
  );
  assert.equal(
    (await call('/v1/chat/completions', { model: 'standard-text', messages: [{ role: 'user', content: '应被能力关闭' }] })).status,
    403,
  );
  assert.equal(
    (await call(adminPath + '/capabilities/' + rawPolicy.body.id, { revision: rawPolicy.body.revision, enabled: true, state: 'enabled' }, 'mk-superadmin-test', 'PATCH')).status,
    200,
  );
  assert.equal((await call('/v1/models')).body.data.length, 2);

  const account = await new IdentityService(db, upstream).authenticate({
    headers: { authorization: 'Bearer sk-alice-test' },
  });
  const credential = serviceCredential(credentialFile),
    gateway = new LingxinInference({ upstream, credential });
  const registry = new ModelRegistry(db, credential, upstream);
  const adapter = (connection = db, timeout = 3000) =>
    new HttpProviderInference({
      db: connection,
      registry: new ModelRegistry(connection, credential, upstream),
      gateway,
      credential,
      timeout,
    });
  const request = (content) => ({
    model: 'standard-text',
    messages: [{ role: 'user', content }],
  });
  const options = () => ({
    requestId: randomUUID(),
    configuration: 'cfg-test',
  });
  const first = options();
  const result = await adapter().generate(account, request('测试幂等'), first);
  const count = requests.length;
  assert.equal(result.text, '标准模型回复');
  assert.notEqual(
    (
      await db.query('SELECT credential FROM model_providers WHERE id=$1', [
        provider.body.id,
      ])
    ).rows[0].credential,
    'provider-secret-for-test',
  );
  assert.equal(
    (await adapter().generate(account, request('测试幂等'), first)).text,
    result.text,
  );
  assert.equal(requests.length, count);
  const identifiers=async rid=>(await db.query('SELECT supplier_request_id,supplier_response_id FROM provider_executions WHERE account_id=$1 AND request_id=$2',[account.id,rid])).rows[0];
  assert.deepEqual(await identifiers(first.requestId),{supplier_request_id:'supplier-request-'+count,supplier_response_id:'chatcmpl-response-'+count});
  // Equal supplier IDs across separate local requests are ambiguous and never attributed.
  await db.query('UPDATE provider_executions SET supplier_request_id=$1 WHERE account_id=$2 AND request_id=$3',['supplier-request-1',account.id,first.requestId]);
  assert.deepEqual((await call(auditPath,auditInput,'mk-superadmin-test')).body.items,[]);
  await db.query('UPDATE provider_executions SET supplier_request_id=$1 WHERE account_id=$2 AND request_id=$3',['supplier-request-'+count,account.id,first.requestId]);

  await assert.rejects(
    adapter().generate(account, request('不同输入'), first),
    { code: 'idempotency_conflict' },
  );
  const withoutTotal = options();
  await adapter().generate(account, request('counts without total'), withoutTotal);
  const readObservation = async id => (await db.query(
    'SELECT observed_usage FROM provider_executions WHERE account_id=$1 AND request_id=$2',
    [account.id,id])).rows[0].observed_usage;
  assert.deepEqual(await readObservation(withoutTotal.requestId), {prompt_tokens:20,completion_tokens:6,cached_tokens:5});
  const rejected = options();
  await assert.rejects(adapter().generate(account, request('rejected with usage'), rejected), {code:'provider_rejected'});
  assert.deepEqual(await readObservation(rejected.requestId), {prompt_tokens:8,completion_tokens:0});
  assert.deepEqual(reservations.get(rejected.requestId).usage, {prompt_tokens:8,completion_tokens:0});
  assert.deepEqual(await identifiers(rejected.requestId),{supplier_request_id:'supplier-request-'+requests.length,supplier_response_id:null});
  const truncated=options();
  await assert.rejects(adapter().generate(account,request('truncated json'),truncated),{code:'invalid_model_response'});
  assert.deepEqual(await identifiers(truncated.requestId),{supplier_request_id:'supplier-request-'+requests.length,supplier_response_id:null});

  await assert.rejects(
    adapter().generate(account, request('length limit'), options()),
    { code: 'incomplete_response' },
  );
  for (const [text, code] of [['empty result', 'upstream_empty_response'], ['missing text', 'empty_response'], ['empty truncated', 'incomplete_response']]) {
    const attempt = options();
    await assert.rejects(adapter().generate(account, request(text), attempt), { code });
    const submitted = requests.length;
    await assert.rejects(adapter().generate(account, request(text), attempt), { code });
    assert.equal(requests.length, submitted, 'terminal classification survives recovery without another provider call');
  }
  const unknown = options();
  await assert.rejects(
    adapter().generate(account, request('network unknown'), unknown),
    { code: 'provider_result_unknown' },
  );
  const afterUnknown = requests.length;
  await assert.rejects(
    adapter().generate(account, request('network unknown'), unknown),
    { code: 'provider_result_unknown' },
  );
  assert.equal(
    requests.length,
    afterUnknown,
    'lost HTTP response must not resubmit',
  );
  finishFailure = true;
  const resume = options();
  await assert.rejects(
    adapter().generate(account, request('持久结果恢复'), resume),
    { code: 'gateway_temporarily_unavailable' },
  );
  finishFailure = false;
  const beforeResume = requests.length;
  assert.equal(
    (await adapter().generate(account, request('持久结果恢复'), resume)).text,
    '标准模型回复',
  );
  assert.equal(
    requests.length,
    beforeResume,
    'restart finalizes durable response without calling provider',
  );
  const expire = async (requestId) =>
    db.query(
      "UPDATE provider_leases SET expires_at=now()-interval '1 second' WHERE request_id=$1",
      [requestId],
    );
  const capacity = async (limit) => {
    const row = (
      await db.query('SELECT revision FROM model_providers WHERE id=$1', [
        provider.body.id,
      ])
    ).rows[0];
    const changed = await call(
      adminPath + '/providers/' + provider.body.id,
      { revision: row.revision, concurrency_limit: limit },
      'mk-superadmin-test',
      'PATCH',
    );
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    return changed.body;
  };
  const until = async (condition) => {
    for (let i = 0; i < 150; i++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail('Concurrent fixture did not reach expected state');
  };
  // Deterministically advance the old uncertain lease, without a real 33s wait.
  await expire(unknown.requestId);
  await expire(truncated.requestId);
  assert.equal((await capacity(2)).concurrency_limit, 2);
  assert.equal(
    (
      await call(
        adminPath + '/models',
        { ...routeBody, id: 'shared-alias' },
        'mk-superadmin-test',
      )
    ).status,
    200,
  );
  const otherAccount = await new IdentityService(
    secondDb,
    upstream,
  ).authenticate({
    headers: { authorization: 'Bearer sk-second-test' },
  });
  const workerA = adapter(db, 20000),
    workerB = adapter(secondDb, 20000);
  const beforeBurst = requests.length,
    beforeReservations = reservations.size;
  peak = 0;
  const failures = [];
  const attempts = Array.from({ length: 12 }, (_, i) => {
    const owner = i % 2 ? otherAccount : account,
      opts = options();
    const input = {
      ...request('hold:burst-' + i),
      model: i % 2 ? 'shared-alias' : 'standard-text',
    };
    const worker = i % 2 ? workerB : workerA;
    return {
      owner,
      opts,
      input,
      result: worker.generate(owner, input, opts).then(
        (result) => ({ result }),
        (error) => {
          failures.push(error);
          return { error };
        },
      ),
    };
  });
  await until(() => held.size === 2 && failures.length === 10);
  assert.equal(requests.length - beforeBurst, 2);
  assert.equal(
    reservations.size - beforeReservations,
    2,
    'capacity rejection precedes gateway reservation',
  );
  assert.equal(active, 2);
  assert.equal(peak, 2);
  assert.equal(
    (
      await call(adminPath + '/providers', undefined, 'mk-superadmin-test')
    ).body.items.find((x) => x.id === provider.body.id).concurrency_used,
    2,
  );
  assert.ok(
    failures.every(
      (e) => e.code === 'provider_concurrency_exceeded' && e.status === 429,
    ),
  );
  const winner = attempts.find((x) => held.has(x.input.messages[0].content));
  await assert.rejects(
    adapter().generate(winner.owner, winner.input, winner.opts),
    { code: 'provider_result_unknown' },
  );
  assert.equal(
    requests.length - beforeBurst,
    2,
    'independent workers do not duplicate a submitted request',
  );
  await capacity(1);
  await assert.rejects(
    adapter().generate(account, request('lowered cap'), options()),
    { code: 'provider_concurrency_exceeded' },
  );
  const [firstHeld, secondHeld] = [...held.keys()];
  held.get(firstHeld)();
  held.delete(firstHeld);
  await attempts.find((x) => x.input.messages[0].content === firstHeld).result;
  await assert.rejects(
    adapter().generate(account, request('still one active'), options()),
    { code: 'provider_concurrency_exceeded' },
  );
  held.get(secondHeld)();
  held.delete(secondHeld);
  await Promise.all(attempts.map((x) => x.result));
  assert.equal(
    (await adapter().generate(account, request('capacity reused'), options()))
      .text,
    '标准模型回复',
  );

  // Cancellation cannot prove remote completion: hold capacity until quarantine expires.
  const cancelOptions = options(),
    cancellable = adapter(db, 20000);
  const cancelled = cancellable
    .generate(account, request('hold:cancel'), cancelOptions)
    .catch((error) => error);
  await until(() => held.has('hold:cancel'));
  await cancellable.cancel(account, cancelOptions.requestId);
  assert.equal((await cancelled).code, 'provider_result_unknown');
  const waiting = options();
  await assert.rejects(
    adapter().generate(account, request('after cancellation'), waiting),
    { code: 'provider_concurrency_exceeded' },
  );
  held.delete('hold:cancel');
  await expire(cancelOptions.requestId);
  assert.equal(
    (await adapter().generate(account, request('after cancellation'), waiting))
      .text,
    '标准模型回复',
  );
  const noResubmit = requests.length;
  await assert.rejects(
    adapter().generate(account, request('hold:cancel'), cancelOptions),
    { code: 'provider_result_unknown' },
  );
  assert.equal(requests.length, noResubmit);

  // Simulate a worker dying before submission. A replacement can reclaim only
  // after expiry; the old owner may neither submit nor delete the new lease.
  const abandoned = attempts.find(
    (x) => ![firstHeld, secondHeld].includes(x.input.messages[0].content),
  );
  const route = await registry.resolve(
    abandoned.owner,
    abandoned.input.model,
    'cfg-test',
  );
  const oldOwner = await workerA.leases.acquire(
    abandoned.owner,
    abandoned.opts.requestId,
    route,
  );
  await assert.rejects(
    workerB.generate(abandoned.owner, abandoned.input, abandoned.opts),
    { code: 'request_in_progress' },
  );
  await expire(abandoned.opts.requestId);
  const newOwner = await workerB.leases.acquire(
    abandoned.owner,
    abandoned.opts.requestId,
    route,
  );
  await workerA.leases.release(
    abandoned.owner,
    abandoned.opts.requestId,
    oldOwner,
  );
  await assert.rejects(
    workerA.leases.submit(abandoned.owner, abandoned.opts.requestId, oldOwner),
    { code: 'provider_lease_lost' },
  );
  await workerB.leases.release(
    abandoned.owner,
    abandoned.opts.requestId,
    newOwner,
  );
  // Full response releases provider capacity even if gateway finalization fails.
  finishFailure = true;
  const durable = options();
  await assert.rejects(
    adapter().generate(account, request('durable before finish'), durable),
    { code: 'gateway_temporarily_unavailable' },
  );
  assert.equal(
    Number(
      (
        await db.query(
          'SELECT count(*) AS n FROM provider_leases WHERE expires_at>now()',
        )
      ).rows[0].n,
    ),
    0,
  );
  finishFailure = false;
  const beforeDurable = requests.length;
  await adapter().generate(account, request('durable before finish'), durable);
  assert.equal(requests.length, beforeDurable);
  reservationFailure = true;
  const retryAdmission = options(),
    beforeAdmission = requests.length;
  await assert.rejects(
    adapter().generate(
      account,
      request('retry gateway admission'),
      retryAdmission,
    ),
    { code: 'concurrency_exceeded' },
  );
  assert.equal(requests.length, beforeAdmission);
  assert.equal(
    Number(
      (
        await db.query(
          'SELECT count(*) AS n FROM provider_leases WHERE expires_at>now()',
        )
      ).rows[0].n,
    ),
    0,
  );
  reservationFailure = false;
  await adapter().generate(
    account,
    request('retry gateway admission'),
    retryAdmission,
  );
  assert.equal(
    requests.length,
    beforeAdmission + 1,
    'retry before provider submission is safe',
  );

  await capacity(2);
  peak = 0;
  const beforeCycles = requests.length;
  await Promise.all(
    [workerA, workerB].map(async (worker, index) => {
      for (let round = 0; round < 50; round++) {
        const response = await worker.generate(
          index ? otherAccount : account,
          {
            ...request(`reuse ${index}/${round}`),
            model: index ? 'shared-alias' : 'standard-text',
          },
          options(),
        );
        assert.equal(response.text, '标准模型回复');
      }
    }),
  );
  assert.equal(requests.length - beforeCycles, 100);
  assert.ok(peak <= 2);
  assert.equal(
    Number(
      (
        await db.query(
          'SELECT count(*) AS n FROM provider_leases WHERE expires_at>now()',
        )
      ).rows[0].n,
    ),
    0,
  );
  t.diagnostic(
    'Provider capacity: 12 competing requests admitted 2; 100 subsequent calls reused capacity with no live leases left.',
  );
});
