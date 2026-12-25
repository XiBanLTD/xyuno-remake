import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoicesService } from '../../src/runtime/voices.js';

test('business voice API keeps authorization, source history and idempotency under SK identity', async (t) => {
  const gateway = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer sk-alice');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'cfg-one', voice: 'voice-shared', available: true }] }));
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { gateway.close(resolve); gateway.closeAllConnections(); }));
  const calls = [];
  const db = { async connect(){return {release(){},async query(query, args) {const sql=typeof query==='string'?query:query.text;
    assert.match(sql, /(?:c\.account_id=\$3|"conversations"\."account_id" = \$3)/); assert.equal(args[2], 'alice');
    const content = '<message>你好。</message><os>旧内心<os>嵌套</os>尾部</os>';
    return {fields:[], rows: args[0] === 'owned-message' ? [query.rowMode === 'array' ? [content] : { content }] : [] };
  }};} };
  const service = new VoicesService(db, { upstream: `http://127.0.0.1:${gateway.address().port}`, bridge: async (account, request) => {
    assert.equal(account.id, 'alice'); calls.push(request);
    if (request.action === 'list') return { registration_available: true, models: ['cosyvoice-v3.5-plus'], registrations: [
      { id: 'private-job', name: '自建音色', voice_code: 'private-voice', state: 'completed' },
    ] };
    return { id: request.operation_id || request.id, status: 'running' };
  } });
  const account = { id: 'alice', credential: 'sk-alice', grants: ['history:read','history:write','chat:voice'] };
  const handle = (method, path, body = {}, requestId = randomUUID()) => service.handle({ account, method, path, body, requestId });
  const catalog = await handle('GET', '/voices');
  assert.equal(catalog.items[0].configuration_id, 'cfg-one');
  assert.equal(catalog.items[1].available, false, 'unprovisioned voice must not pretend to be an authorized configuration');
  assert.equal(catalog.items[1].can_delete, true);
  assert.equal(catalog.real_standalone_tts, false);
  await handle('POST', '/voices/registrations', { name: '录音', mime: 'audio/webm', data: Buffer.from('fixture-audio').toString('base64') });
  assert.equal(calls.at(-1).action, 'registration');
  await assert.rejects(handle('POST', '/voices/registrations', { name: '录音', mime: 'audio/webm', data: 'not base64' }));
  await assert.rejects(handle('POST', '/voices/cfg-one/preview', { billingPurpose: 'system_preview' }));
  await assert.rejects(handle('POST', '/voices/cfg-one/preview', {}, 'not-uuid'));
  await handle('POST', '/voices/tts', { voice_id: 'cfg-one', conversation_id: 'conversation', message_id: 'owned-message' });
  assert.equal(calls.at(-1).text, '你好。');
  await assert.rejects(handle('POST', '/voices/tts', { voice_id: 'cfg-one', conversation_id: 'other', message_id: 'foreign-message' }), { code: 'not_found' });
  await handle('GET', '/voices/jobs/job/audio'); assert.equal(calls.at(-1).action, 'audio');
  await handle('DELETE', '/voices/private-job'); assert.equal(calls.at(-1).action, 'deletion');
  await handle('POST', '/voices/private-job/binding'); assert.equal(calls.at(-1).action, 'binding');
  await handle('GET', '/voices/private-job/binding'); assert.equal(calls.at(-1).action, 'binding_status');
  await handle('DELETE', '/voices/private-job/binding'); assert.equal(calls.at(-1).action, 'unbinding');
  await assert.rejects(handle('POST', '/voices/private-job/binding', { app_id:'other' }));
  await assert.rejects(handle('POST', '/voices/private-job/binding', {}, 'not-uuid'));
  assert.equal(await handle('GET', '/unrelated'), undefined);
});

test('voice capabilities honor write and speech grants while owned voices remain visible to readers', async () => {
  const calls = [];
  const service = new VoicesService({}, { upstream:'http://127.0.0.1', bridge:async (_, request) => {
    calls.push(request);
    return { registration_available:true, registrations:[{id:'own',voice_code:'own-voice',state:'completed'}] };
  } });
  service.configurations = async () => [];
  const reader = {id:'a',grants:['history:read']};
  const read = await service.list(reader);
  assert.equal(read.items.length,1);
  for (const capability of ['registration_available','preview_available','tts_available','binding_available']) assert.equal(read[capability],false);
  assert.equal(read.items[0].can_delete,false);
  const writer = {...reader,grants:['history:read','history:write']};
  const written = await service.list(writer);
  assert.equal(written.registration_available,true); assert.equal(written.binding_available,true);
  assert.equal(written.preview_available,false); assert.equal(written.tts_available,false);
  assert.equal(written.items[0].can_delete,true);
  for (const [account,action] of [[reader,'registration'],[reader,'binding'],[reader,'deletion'],[writer,'tts'],[writer,'preview']]) {
    const count = calls.length;
    await assert.rejects(service.call(account,{action}), {code:'permission_denied',status:403});
    assert.equal(calls.length,count,'reject before calling management bridge');
  }
  await service.call(reader,{action:'binding_status'});
});

test('presets replace duplicate inherited catalog entries without changing model configurations', async () => {
  const configs = [{ id:'cfg-default', voice:'', available:true }];
  const service = new VoicesService({}, { bridge:async () => ({ registrations:[], configurations:[
    { id:'cfg-default', voice:'voice-public', label:'应用默认音色', available:true },
    { id:'preset-shared', voice:'voice-public', label:'默认音色', available:true, speech_only:true, preset:true },
    { id:'preset-second', voice:'voice-second', label:'沉稳男', available:true, speech_only:true, preset:true },
  ]}) });
  service.configurations = async () => configs;
  const list = await service.list({id:'ordinary',grants:['history:read','history:write','chat:voice']});
  assert.deepEqual(list.items.map(r=>r.configuration_id), ['preset-shared','preset-second']);
  assert(list.items.every(r=>r.preset && !r.owned && !r.can_delete && r.available));
  assert.equal(list.items[0].name,'默认音色');
  assert.deepEqual(list.items[0].configuration_aliases, ['cfg-default']);
  assert.equal(configs.length,1); assert.equal(configs[0].id,'cfg-default');
});

test('closing cloning keeps catalog, playback and binding capabilities independent', async () => {
  const reason = '音色克隆已关闭，请选择已有音色。';
  const service = new VoicesService({}, { bridge:async () => ({
    cloning_enabled:false, registration_available:false, registration_reason:reason,
    registrations:[{ id:'private', name:'已有私人音色', state:'completed', voice_code:'voice-private' }],
    configurations:[{ id:'preset-one', voice:'voice-public', available:true, speech_only:true, preset:true }],
  }) });
  service.configurations = async () => [];
  const catalog = await service.list({ id:'user', grants:['history:read','history:write','chat:voice'] });
  assert.equal(catalog.cloning_enabled, false);
  assert.equal(catalog.registration_available, false);
  assert.equal(catalog.registration_reason, reason);
  for (const key of ['preview_available','tts_available','binding_available']) assert.equal(catalog[key], true);
  assert.equal(catalog.items.length, 2);
  assert(catalog.items.find(r=>r.preset).available);
  assert.equal(catalog.items.find(r=>r.owned).name, '已有私人音色');
});

test('WebApp voice uploads accept 5 MiB and reject the next byte before the bridge', async () => {
  const calls = [];
  const service = new VoicesService({}, { bridge: async (_, request) => { calls.push(request); return { id: request.operation_id, status: 'running' }; } });
  const account = { id: 'owner', grants: ['history:read', 'history:write'] };
  const upload = size => service.handle({ account, method: 'POST', path: '/voices/registrations', requestId: randomUUID(),
    body: { name: 'boundary', mime: 'audio/wav', data: Buffer.alloc(size, 1).toString('base64') } });
  await upload(5 * 1024 * 1024);
  await assert.rejects(upload(5 * 1024 * 1024 + 1), { code: 'invalid_audio', status: 413 });
  assert.equal(calls.length, 1);
});

test('private binding list reflects gateway authorization and keeps stale bindings reclaimable', async () => {
  const service = new VoicesService({}, { upstream:'http://127.0.0.1', bridge:async () => ({registration_available:true, registrations:[
    {id:'active',voice_code:'own-voice',state:'completed',binding_status:'ready',has_binding:true},
    {id:'stale',voice_code:'old-voice',state:'completed',binding_status:'failed',has_binding:true,message:'APP已变化'},
  ]}) });
  service.configurations = async () => [{id:'cfg-private',voice:'own-voice',available:true}];
  const catalog = await service.list({id:'a',grants:['history:read','history:write','chat:voice']});
  const active = catalog.items.find((r) => r.id==='active'), stale = catalog.items.find((r) => r.id==='stale');
  assert.equal(active.configuration_id,'cfg-private'); assert.equal(active.available,true); assert.equal(active.can_delete,false);
  assert.equal(stale.has_binding,true); assert.equal(stale.available,false); assert.equal(stale.can_delete,false);
  assert.equal(stale.description,'APP已变化');
});

test('voice jobs map only known diagnostics without mutating management results or failure state', async () => {
  const examples = [
    ['上游结果已核对；未自动重发，请由原SK用新的操作编号重新启用或解除绑定。', '音色处理结果已确认，请重新点击启用或解除绑定。'],
    ['上游应用管理失败（ModelMismatch）：模型不匹配', '音色服务暂不可用，请稍后重试或联系客服。'],
    ['试听失败（RuntimeError），请稍后重试。', '试听失败，请稍后重试。'],
    ['音频格式不支持，请上传 WAV 文件。', '音频格式不支持，请上传 WAV 文件。'],
    ['上游操作结果待核实，不会自动重复创建或删除。', '上游操作结果待核实，不会自动重复创建或删除。'],
    ['试听失败（音色已删除），请选择其他音色。', '试听失败（音色已删除），请选择其他音色。'],
  ];
  const originals = examples.map(([message], id) => Object.freeze({ id: String(id), status: 'failed', code: 'upstream_error', message }));
  const service = new VoicesService({}, { bridge: async (_, request) => originals[Number(request.id)] });
  const account = { id: 'a', grants: ['history:read'] };
  for (const [index, [raw, expected]] of examples.entries()) {
    const result = await service.handle({ account, method: 'GET', path: `/voices/jobs/${index}` });
    assert.deepEqual(result, { ...originals[index], message: expected });
    assert.equal(originals[index].message, raw, 'management diagnostics remain intact');
    if (raw === expected) assert.equal(result, originals[index], 'unrecognized messages pass through unchanged');
  }
});

test('mapped voice descriptions retain binding state and reader permissions', async () => {
  const raw = '上游结果已核对；未自动重发，请由原SK用新的操作编号重新启用或解除绑定。';
  const registration = Object.freeze({ id: 'own', voice_code: 'own-voice', state: 'completed', binding_status: 'failed', has_binding: true, message: raw });
  const service = new VoicesService({}, { bridge: async () => ({ registration_available: true, registrations: [registration] }) });
  service.configurations = async () => [];
  const catalog = await service.list({ id: 'a', grants: ['history:read'] });
  assert.equal(catalog.items[0].description, '音色处理结果已确认，请重新点击启用或解除绑定。');
  assert.equal(catalog.items[0].status, 'completed');
  assert.equal(catalog.items[0].binding_status, 'failed');
  assert.equal(catalog.items[0].has_binding, true);
  assert.equal(catalog.items[0].available, false);
  assert.equal(catalog.items[0].can_delete, false);
  assert.equal(catalog.binding_available, false);
  assert.equal(catalog.registration_available, false);
  assert.equal(registration.message, raw);
});

test('HTTP management errors keep status and code while mapping only known messages', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'voice-public-message-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tokenFile = join(directory, 'test-token');
  writeFileSync(tokenFile, 'test-management-token-with-32-characters', { mode: 0o600 });
  const management = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { request } = JSON.parse(body);
    const ordinary = request.id === 'denied';
    res.statusCode = ordinary ? 403 : request.id === 'job' ? 200 : 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(request.id === 'job'
      ? { id: 'job', status: 'failed', message: '试听失败（RuntimeError），请稍后重试。' }
      : { error: { message: ordinary ? '当前账号无权使用此音色。' : '上游应用管理失败（ServiceUnavailable）：网络错误' } }));
  });
  await new Promise((resolve) => management.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { management.close(resolve); management.closeAllConnections(); }));
  const service = new VoicesService({}, { management: `http://127.0.0.1:${management.address().port}`, tokenFile });
  const account = { id: 'a', credential: 'test-credential', grants: ['history:read'] };
  await assert.rejects(service.call(account, { action: 'status', id: 'error' }), {
    status: 503, code: 'voice_operation_failed', message: '音色服务暂不可用，请稍后重试或联系客服。',
  });
  await assert.rejects(service.call(account, { action: 'status', id: 'denied' }), {
    status: 403, code: 'voice_operation_failed', message: '当前账号无权使用此音色。',
  });
  assert.deepEqual(await service.call(account, { action: 'status', id: 'job' }), {
    id: 'job', status: 'failed', message: '试听失败，请稍后重试。',
  });
});

test('speech-only grants become selectable without claiming a text execution route', async () => {
  const service = new VoicesService({}, { upstream:'http://127.0.0.1', bridge:async () => ({
    registration_available:true,
    configurations:[{id:'cfg-speech',voice:'private',label:'私有音色',available:true,speech_only:true}],
    registrations:[{id:'registration',voice_code:'private',state:'completed',has_binding:true,binding_status:'ready'}],
  }) });
  service.configurations = async () => [{id:'cfg-speech',voice:'private',available:false}];
  const catalog = await service.list({id:'owner',grants:['history:read','history:write','chat:voice']});
  assert.equal(catalog.items.find(r=>r.id==='registration').available,true);
  assert.equal(catalog.items.find(r=>r.id==='registration').configuration_id,'cfg-speech');
  service.configurations = async () => [];
  assert.equal((await service.list({id:'owner',grants:['history:read']})).items.find(r=>r.id==='registration').available,true);
});

test('voice stream flushes audio while running, then terminates without cancellation', async (t) => {
  let reads=0;const calls=[];
  const service=new VoicesService({}, {bridge:async (_,request)=>{
    calls.push(request.action);
    return reads++===0 ? {data:'T2dnUw==',offset:4,status:'running',encoding:'opus',done:false}
      : {data:'',offset:4,status:'completed',encoding:'opus',done:true};
  }});
  const server=http.createServer((req,res)=>service.stream({grants:['history:read','history:write']},'12345678-1234-1234-1234-123456789abc',res));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const response=await fetch('http://127.0.0.1:'+server.address().port);
  assert.equal(response.headers.get('x-accel-buffering'),'no');
  const frames=(await response.text()).trim().split('\n').map(JSON.parse);
  assert.equal(frames[0].status,'running');assert.equal(frames[0].data,'T2dnUw==');assert.equal(frames.at(-1).done,true);
  assert.deepEqual(calls,['stream','stream']);
});

test('disconnecting a running stream requests cancellation only for its authorized job', async (t) => {
  const calls=[];let cancelled;const cancellation=new Promise(r=>cancelled=r);
  const service=new VoicesService({}, {bridge:async (_,request)=>{
    calls.push(request);
    if(request.action==='cancel'){cancelled();return {};}
    return {data:'',offset:0,status:'running',encoding:'opus',done:false};
  }});
  const server=http.createServer((req,res)=>service.stream({grants:['history:read','history:write']},'12345678-1234-1234-1234-123456789abc',res));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const abort=new AbortController();const response=await fetch('http://127.0.0.1:'+server.address().port,{signal:abort.signal});
  await response.body.getReader().read();abort.abort();
  await Promise.race([cancellation,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('no cancellation')),2000);timer.unref();})]);
  assert.equal(calls.at(-1).action,'cancel');assert.equal(calls.at(-1).id,'12345678-1234-1234-1234-123456789abc');
});


test('preparation requires speech and write permissions and accepts no injected configuration', async () => {
  const calls = [];
  const service = new VoicesService({}, {bridge: async (_account, request) => { calls.push(request); return {status:'ready'}; }});
  const handle = (grants, body = {}) => service.handle({account:{grants}, method:'POST', path:'/voices/cfg-one/prepare', body});
  await assert.rejects(handle(['history:write']), {status:403});
  await assert.rejects(handle(['chat:voice']), {status:403});
  await assert.rejects(handle(['history:write','chat:voice'], {sn:'other'}));
  assert.equal(calls.length, 0);
  assert.equal((await handle(['history:write','chat:voice'])).status, 'ready');
  assert.deepEqual(calls, [{action:'prepare',voice_id:'cfg-one'}]);
});
