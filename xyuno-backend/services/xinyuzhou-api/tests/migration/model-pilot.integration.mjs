import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localPilotDatabase } from '../helpers/local-pilot-database.mjs';
import { test } from 'node:test';
import { endpointFixture } from '../helpers/endpoint-fixture.mjs';
import routes from '../fixtures/model-pilot/routes.mjs';

test('pilot tenant uses priced Qwen and DeepSeek routes alongside the legacy Lingxin route', async t => {
  assert.ok(!process.env.XYUNO_ENDPOINT_DATA_SEED && !process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE,
    'Pilot requires a fresh disposable cluster');
  const usage = { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 };
  const calls = [];
  const lingxin = 'qwen3.7-plus';
  const fixture = await endpointFixture(t, 'model_pilot', {
    useRuntimeInference: true,
    createTestDatabase: process.env.XYUNO_PILOT_LOCAL_PG === '1' ? localPilotDatabase : undefined,
    async upstreamHandler(req, res) {
      const route = routes.find(r => req.url === '/' + r.provider + '/v1/chat/completions');
      const gateway = ['/internal/v1/external/reserve', '/internal/v1/external/finish', '/internal/v1/inference'];
      if (!route && !gateway.includes(req.url)) return false;
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const reply = (value, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
        return true;
      };
      if (route) {
        const procurementTest = body.messages.at(-1).content === 'procurement';
        if (procurementTest) assert.match(req.headers.authorization,/^Bearer fixture-purchase-[12]$/);
        else assert.equal(req.headers.authorization, 'Bearer fixture-' + route.provider);
        assert.equal(body.model, route.upstream_model);
        assert.equal(body[route.output_parameter], 32);
        assert.equal(body.stream, false);
        calls.push(body.model);
        const scenario = body.messages.at(-1).content;
        if (scenario === 'body-timeout') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.write('{"choices":');
          return true;
        }
        if (scenario === 'timeout') return true; // leave the provider socket pending until aborted
        return reply({ choices: [{ message: { content: route.provider }, finish_reason: scenario === 'truncated' ? 'length' : 'stop' }],
          ...(scenario === 'missing' ? {} : { usage: procurementTest ? {...usage,prompt_cache_hit_tokens:5,prompt_cache_miss_tokens:15} :
            scenario === 'bailian-cache' ? {...usage,prompt_tokens_details:{cached_tokens:8}} : usage }) });
      }
      assert.equal(req.headers.authorization, 'Bearer ' + fixture.tokens.alice);
      if (req.url === '/internal/v1/inference') {
        assert.equal(body.model, lingxin);
        calls.push(lingxin);
        return reply({ choices: [{ message: { content: '灵芯' }, finish_reason: 'stop' }] });
      }
      // Stand in for the gateway process, exercising the same PostgreSQL ledger functions.
      const owner = fixture.identities.get(fixture.tokens.alice);
      const key = [owner.tenant_id, owner.user_id, req.headers['idempotency-key']];
      if (req.url.endsWith('/reserve')) {
        const { rows } = await fixture.db.query(
          'SELECT endpoint_model_pilot_billing.reserve($1,$2,$3,$4,$5,$6) AS result',
          [...key, JSON.stringify(body.model), body.model, body.messages.map(m => m.content.length).reduce((a,b) => a+b,0)]);
        const reservation = rows[0].result;
        if (!reservation.ok) return reply({ error: { code: reservation.code } }, reservation.http);
        return reply({ request: { status: 'running' } });
      }
      const { rows } = await fixture.db.query(
        "SELECT endpoint_model_pilot_billing.finish($1,$2,$3,$4,$5,$6,NULL,$7) AS result",
        [...key, body.error_code === 'provider_result_unknown' ? 'unknown' : body.error_code ? 'failed' : 'success',
          body.text?.length ?? null, body.usage ? JSON.stringify(body.usage) : null, body.error_code || '']);
      assert.ok(rows[0].result.ok);
      return reply({ status: 'completed' });
    },
  });
  const { call, db, upstream } = fixture;
  const root = { actor: 'root' };
  const chat = model => ({ model, messages: [{ role: 'user', content: '测试' }] });
  await db.query("SELECT endpoint_model_pilot_billing.adjust('tenant-a','alice','pilot-credit',1000,'test')");
  for (const route of routes) {
    const provider = await call('POST', '/admin/v1/providers', {
      name: route.provider, base_url: upstream + '/' + route.provider + '/v1',
      api_key: 'fixture-' + route.provider, concurrency_limit: 1,
    }, root);
    const model = await call('POST', '/admin/v1/models', {
      id: route.id, provider_id: provider.id, upstream_model: route.upstream_model,
      context_tokens: 4096, output_tokens: 32, output_parameter: route.output_parameter,
      allowed_tenants: ['tenant-a'], allowed_configurations: ['test'], enabled: false,
    }, root);
    await call('POST', '/admin/v1/product/prices', {
      model: route.id, mode: 'tokens', revision: 0, enabled: true,
      input_price: route.input_price, output_price: route.output_price, max_charge: 100,
    }, root);
    await call('PATCH', '/admin/v1/models/' + route.id, { revision: model.revision, enabled: true }, root);
  }
  const list = async actor => (await call('GET', '/v1/models', undefined, { actor })).data.map(m => m.id).sort();
  assert.deepEqual(await list('alice'), [lingxin, ...routes.map(r => r.id)].sort());
  assert.deepEqual(await list('carol'), [lingxin]);
  for (const route of routes) {
    await call('POST', '/v1/chat/completions', chat(route.id), { actor: 'carol', status: 403, code: 'model_not_available' });
    await call('POST', '/v1/chat/completions', { ...chat(route.id), max_tokens: 33 }, { status: 400, code: 'invalid_parameter' });
    const key = randomUUID();
    for (let i = 0; i < 2; i++) {
      const result = await call('POST', '/v1/chat/completions', chat(route.id), { key });
      assert.equal(result.choices[0].message.content, route.provider);
      assert.deepEqual(result.usage, usage);
    }
    const { rows } = await db.query(
      "SELECT model, charged, reserved, status FROM endpoint_model_pilot_billing.executions WHERE tenant_id='tenant-a' AND user_id='alice' AND request_id=$1", [key]);
    assert.deepEqual(rows, [{ model: route.id, charged: route.provider === 'qwen' ? '32' : '58', reserved: '100', status: 'settled' }]);
  }
  const legacy = await call('POST', '/v1/chat/completions', chat(lingxin));
  assert.equal(legacy.choices[0].message.content, '灵芯');
  assert.ok(!legacy.usage);
  assert.deepEqual(calls, [...routes.map(r => r.upstream_model), lingxin]);
  const wallet = await db.query("SELECT endpoint_model_pilot_billing.wallet_view('tenant-a','alice') AS wallet");
  assert.equal(wallet.rows[0].wallet.available, 910);
  assert.equal(wallet.rows[0].wallet.held, 0);

  const base = '/admin/v1/product/model-usage';
  const requestBillPath = '/admin/v1/product/billing/request?usage_id=';
  const dealer = { actor: 'dealer' };
  const scoped = await call('GET', base + '?tenant_id=tenant-a&user_id=alice&model=qwen-plus-direct', undefined, dealer);
  assert.equal(scoped.items.length, 1, 'two submissions with one request ID have one usage row');
  const settled = await call('GET', requestBillPath + scoped.items[0].id, undefined, dealer);
  assert.deepEqual(settled.usage, usage);
  assert.deepEqual(settled.ledger.map(l => [l.kind,l.amount,l.held_change]), [['reserve','0','100'],['settle','-32','-100']]);
  assert.equal(Number(settled.released), 68);

  for (const [scenario, status, code] of [['missing',200],['truncated',502,'incomplete_response'],['body-timeout',502,'provider_result_unknown'],['timeout',502,'provider_result_unknown']]) {
    const key = randomUUID();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const timer = scenario.endsWith('timeout') ? t.mock.method(AbortSignal,'timeout', ms => timeout(ms === 180000 ? 120 : ms)) : null;
    try {
      await call('POST','/v1/chat/completions',{ model: scenario === 'body-timeout' ? routes[1].id : routes[0].id, messages:[{role:'user',content:scenario}] },{key,status,code});
    } finally { timer?.mock.restore(); }
    const { items } = await call('GET', base, undefined, dealer);
    const item = items.find(r => r.request_id === key);
    const detail = await call('GET',requestBillPath + item.id,undefined,dealer);
    assert.equal(detail.status, { missing:'pending_usage', truncated:'released', 'body-timeout':'pending_reconcile', timeout:'pending_reconcile' }[scenario]);
    assert.deepEqual(detail.usage, scenario === 'truncated' ? usage : null);
    assert.equal(Number(detail.charged),0);
    assert.deepEqual(detail.ledger.map(l => l.kind), scenario === 'truncated' ? ['reserve','release'] : ['reserve']);
    if (scenario === 'timeout') {
      await db.query("UPDATE endpoint_model_pilot_billing.executions SET reconcile_after=now() WHERE tenant_id='tenant-a' AND user_id='alice' AND request_id=$1",[key]);
      await db.query('SELECT endpoint_model_pilot_billing.reconcile()');
      const released = await call('GET',requestBillPath + item.id,undefined,dealer);
      assert.deepEqual(released.ledger.map(l => l.kind), ['reserve','release']);
      assert.equal(Number(released.released),100);
    }
  }
  // Same user and request identifiers can be owned by a different tenant.
  await db.query("SELECT endpoint_model_pilot_billing.reserve('tenant-b','alice',$1,'other','other-free',0)",[settled.request_id]);
  const other = (await call('GET',base + '?tenant_id=tenant-b',undefined,root)).items;
  assert.equal(other.length,1);
  assert.equal(other[0].request_id,settled.request_id);
  await call('GET',base + '?tenant_id=tenant-b',undefined,{...dealer,status:403});
  await call('GET',requestBillPath + other[0].id,undefined,{...dealer,status:404});
  assert.ok((await call('GET',base,undefined,dealer)).items.every(r => r.tenant_id === 'tenant-a'));
  assert.deepEqual((await call('GET',base + '?user_id=bob',undefined,dealer)).items,[]);
  const first = await call('GET',base + '?limit=1',undefined,dealer);
  const second = await call('GET',base + '?limit=1&cursor=' + first.next_cursor,undefined,dealer);
  assert.ok(BigInt(first.items[0].id) > BigInt(second.items[0].id));

  assert.equal(other[0].user_name, 'alice', 'an unlinked bill keeps its UID as the display fallback');
  await db.query("UPDATE accounts SET display=jsonb_build_object('name','Team_A%') WHERE tenant_id='tenant-a' AND upstream_user_id='alice'");
  await db.query("INSERT INTO accounts(id,tenant_id,upstream_user_id,display) VALUES('pilot-namesake','tenant-b','alice',jsonb_build_object('name','Team_A%')) ON CONFLICT(tenant_id,upstream_user_id) DO UPDATE SET display=EXCLUDED.display");
  const byName = base + '?user_name=' + encodeURIComponent('m_a%');
  const matches = (await call('GET',byName,undefined,root)).items;
  assert.deepEqual([...new Set(matches.map(row=>row.tenant_id))].sort(), ['tenant-a','tenant-b']);
  assert.ok(matches.every(row=>row.user_name === 'Team_A%'));
  assert.ok((await call('GET',byName,undefined,dealer)).items.every(row=>row.tenant_id === 'tenant-a'));
  assert.deepEqual((await call('GET',base+'?user_name='+encodeURIComponent('Team%'),undefined,root)).items, []);
  await db.query("UPDATE accounts SET display=jsonb_build_object('name','Zed') WHERE tenant_id='tenant-b' AND upstream_user_id='alice'");

  // Compare each paged order to its complete result. Repeated user/request values span tenants.
  for (const field of ['user_name','tenant_id','user_id','request_id','created_at']) {
    for (const direction of ['asc','desc']) {
      const sorted = base + '?sort=' + field + ':' + direction;
      const full = (await call('GET',sorted + '&limit=100',undefined,root)).items;
      const page = await call('GET',sorted + '&limit=1',undefined,root);
      const next = await call('GET',sorted + '&limit=1&cursor=' + page.next_cursor,undefined,root);
      assert.deepEqual([page.items[0].id,next.items[0].id],full.slice(0,2).map(row=>row.id));
      for (let index = 1; index < full.length; index++) {
        const a = full[index-1][field], b = full[index][field];
        assert.ok(direction === 'asc' ? a <= b : a >= b);
      }
    }
  }

  await t.test('procurement account reconciles two keys, balance failures and duplicate daily bills',async t => {
    const id='contract-a', prefix='/admin/v1/procurement/'+id+'/';
    const keyCalls=[];
    let failed=false;
    const original=globalThis.fetch;
    const mock=t.mock.method(globalThis,'fetch',async (url,options)=>{
      if(String(url)==='https://api.deepseek.com/user/balance'){
        keyCalls.push(options.headers.Authorization);
        return failed ? new Response('',{status:503}) : Response.json({is_available:true,balance_infos:[
          {currency:'CNY',total_balance:'8',topped_up_balance:'5',granted_balance:'3'}]});
      }
      if(String(url)==='https://api.deepseek.com/v1/chat/completions')
        return original(upstream+'/deepseek/v1/chat/completions',options);
      assert.equal(new URL(String(url)).hostname,'127.0.0.1');
      return original(url,options);
    });
    try {
      await call('GET','/admin/v1/procurement',undefined,{actor:'dealer',status:403});
      await call('POST','/admin/v1/procurement',{id,name:'采购测试',vendor:'deepseek',unit:'CNY',threshold:'10'},root);
      await call('POST',prefix+'rates',{model:routes[1].upstream_model,input_rate:'2',cached_rate:'1',output_rate:'5'},root);
      for(const n of [1,2]){
        const provider=await call('POST','/admin/v1/providers',{name:'采购连接 '+n,base_url:'https://api.deepseek.com/v1',api_key:'fixture-purchase-'+n},root);
        await call('POST',prefix+'connections',{provider_id:provider.id},root);
        const model='purchase-test-'+n;
        await call('POST','/admin/v1/models',{id:model,provider_id:provider.id,upstream_model:routes[1].upstream_model,
          context_tokens:4096,output_tokens:32,output_parameter:'max_tokens',allowed_tenants:['tenant-a'],allowed_configurations:['test']},root);
        const key=randomUUID(),request={model,messages:[{role:'user',content:'procurement'}]};
        await call('POST','/v1/chat/completions',request,{key});
        await call('POST','/v1/chat/completions',request,{key});
      }
      const op=randomUUID();
      for(let n=0;n<2;n++)await call('POST',prefix+'sync',{}, {...root,key:op});
      assert.equal(keyCalls.length,1);
      const day=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
      const report=async()=> (await call('GET','/admin/v1/supplier-costs?day='+day,undefined,root)).items;
      const [before]=await report();
      assert.equal(Number(before.balance),8);
      assert.equal(before.alert,'低余额');
      assert.equal(Number(before.calls),2);
      assert.equal(Number(before.estimate),0.00013); // two * (15*2 + 5*1 + 6*5) / 1M
      failed=true;
      assert.equal((await call('POST',prefix+'sync',{},root)).status,'failed');
      await call('POST',prefix+'rates',{model:routes[1].upstream_model,input_rate:'9',cached_rate:'9',output_rate:'9'},root);
      const bill={day,reference:'fixture-day-001',amount:'0.00015'};
      await Promise.all([1,2].map(()=>call('POST',prefix+'bills',bill,root)));
      await call('POST',prefix+'bills',{...bill,amount:'9'},{...root,status:409,code:'bill_conflict'});
      const csv={csv:'day,reference,amount\n'+day+',fixture-day-001,0.00015'};
      await call('POST',prefix+'bill-import',csv,root);
      await call('POST',prefix+'bill-import',csv,root);
      await call('POST',prefix+'bill-import',{csv:'day,reference,amount\n2020-01-01,older,1\n'+day+',conflict,2'},
        {...root,status:409,code:'bill_conflict'});
      const items=await report();
      assert.equal(items.length,1);
      const [row]=items;
      assert.equal(row.observed_at,before.observed_at);
      assert.equal(row.freshness,'同步失败');
      assert.equal(Number(row.balance),8);
      assert.equal(Number(row.paid),5);
      assert.equal(Number(row.granted),3);
      assert.equal(Number(row.difference),0.00002);
      assert.equal(Number(row.unpriced),0);
      assert.equal((await call('GET','/admin/v1/procurement',undefined,root)).items[0].connections.length,2);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM procurement_bills')).rows[0].n,1);
      const qwen='bailian-fixture';
      await call('POST','/admin/v1/procurement',{id:qwen,name:'百炼测试',vendor:'qwen',unit:'CNY',threshold:'100'},root);
      const confirmed=new Date().toISOString(), manual='/admin/v1/procurement/'+qwen+'/';
      await call('POST',manual+'balance',{reference:'cloud-1',balance:'120',observed_at:confirmed},root);
      const provider=(await call('GET','/admin/v1/providers',undefined,root)).items.find(p=>p.name==='qwen');
      await call('POST',manual+'connections',{provider_id:provider.id},root);
      await db.query("UPDATE provider_leases SET expires_at=now()-interval '1 second' WHERE provider_id=$1",[provider.id]);
      await call('POST','/v1/chat/completions',chat(routes[0].id));
      const incomplete=(await report()).find(a=>a.id===qwen);
      assert.equal(incomplete.alert,'正常');
      assert.equal(incomplete.source,'manual');
      assert.equal(Number(incomplete.unpriced),1);
      assert.equal(incomplete.estimate,null);
      assert.equal(incomplete.difference,null);
      await call('POST',manual+'rates',{model:routes[0].upstream_model,input_rate:'2',cached_rate:'1',output_rate:'5'},root);
      await call('POST','/v1/chat/completions',{model:routes[0].id,messages:[{role:'user',content:'bailian-cache'}]});
      const priced=(await report()).find(a=>a.id===qwen);
      assert.equal(Number(priced.calls),2);
      assert.equal(Number(priced.unpriced),1); // Earlier unpriced call keeps its original snapshot.
      assert.equal(Number(priced.estimate),0.000062); // (12*2 + 8*1 + 6*5) / 1M
      assert.equal(priced.difference,null);
      await call('POST','/admin/v1/procurement',{id:'lx',name:'灵芯测试',vendor:'ali-lingxin',unit:'次',threshold:'2'},root);
      await call('POST','/admin/v1/procurement',{id:'lx-duplicate',name:'灵芯',vendor:'lingxin',unit:'次',threshold:'2'},
        {...root,status:409,code:'account_exists'});
      await call('POST','/admin/v1/procurement/lx/rates',{model:lingxin,call_rate:'1'},root);
      const gatewayId=randomUUID();
      await db.query("SELECT endpoint_model_pilot_billing.reserve('tenant-a','alice',$1,'unit',$2,0)",[gatewayId,lingxin]);
      await db.query("SELECT endpoint_model_pilot_billing.finish('tenant-a','alice',$1,'success',4)",[gatewayId]);
      const lx=(await report()).find(a=>a.id==='lx');
      assert.equal(lx.vendor,'lingxin');
      assert.equal(Number(lx.estimate),1);
      assert.equal(lx.unit,'次');
      assert.equal(lx.balance,null);

      await t.test('Kimi procurement binding attributes a request to its executing channel', async () => {
        const kimiId='kimi-fixture';
        await call('POST','/admin/v1/procurement',{id:kimiId,name:'Kimi 测试',vendor:'kimi',unit:'CNY',threshold:'5'},root);
        const connection=await call('POST','/admin/v1/providers',{
          name:'Kimi 测试连接',base_url:upstream+'/qwen/v1',api_key:'fixture-qwen',
        },root);
        await call('POST','/admin/v1/procurement/'+kimiId+'/connections',{provider_id:connection.id},root);
        const route=await call('POST','/admin/v1/models',{id:'kimi:test',provider_id:connection.id,upstream_model:routes[0].upstream_model,
          context_tokens:4096,output_tokens:32,output_parameter:routes[0].output_parameter,allowed_tenants:['tenant-a']},root);
        await call('POST','/v1/chat/completions',chat(route.id));
        const reads=await call('GET',base+'?channel=kimi',undefined,dealer);
        assert.deepEqual(reads.items.map(row=>[row.model,row.channel]),[[route.id,'kimi']]);
        assert.equal(Number((await report()).find(row=>row.id===kimiId).calls),1);
        const modelPath='/admin/v1/models/'+encodeURIComponent(route.id);
        const disable={enabled:false,revision:route.revision};
        await call('PATCH',modelPath,disable,{...dealer,status:403,code:'permission_denied'});
        await call('PATCH',modelPath,{...disable,revision:Number(route.revision)+1},{...root,status:409,code:'revision_conflict'});
        await call('PATCH',modelPath,disable,root);
        assert.ok(!(await list('alice')).includes(route.id));
        await call('POST','/v1/chat/completions',chat(route.id),{status:403,code:'model_not_available'});
        const history=await call('GET',base+'?channel=kimi',undefined,dealer);
        assert.deepEqual(history.items.map(row=>row.id),reads.items.map(row=>row.id));
        assert.ok((await list('alice')).includes(lingxin));

      });

      await t.test('business reads show authorized channels and preserve channel at execution time', async () => {
        const pricesPath='/admin/v1/product/prices';
        const newRoute={id:'deepseek-via-bailian',provider_id:provider.id,upstream_model:routes[0].upstream_model,
          context_tokens:4096,output_tokens:32,output_parameter:'max_tokens',allowed_tenants:['tenant-a']};
        const visible=await call('POST','/admin/v1/models',newRoute,root);
        await call('POST','/admin/v1/models',{...newRoute,id:'tenant-b-private',allowed_tenants:['tenant-b']},root);
        const prices=await call('GET',pricesPath,undefined,dealer);
        assert.equal(prices.default_mode,'free');
        assert.ok(!prices.items.some(p=>p.model===visible.id));
        assert.deepEqual(prices.routes.find(r=>r.model===visible.id),{model:visible.id,channel:'qwen',enabled:true});
        assert.ok(!prices.routes.some(r=>r.model==='tenant-b-private'));
        assert.ok((await call('GET',pricesPath,undefined,root)).routes.some(r=>r.model==='tenant-b-private'));
        assert.deepEqual(prices.routes.find(r=>r.model===lingxin),{model:lingxin,channel:'lingxin',enabled:true});

        const requestId=randomUUID();
        await call('POST','/v1/chat/completions',chat(visible.id),{key:requestId});
        const otherConnection=(await call('GET','/admin/v1/providers',undefined,root)).items.find(p=>p.name==='采购连接 1');
        await call('PATCH','/admin/v1/models/'+visible.id,{provider_id:otherConnection.id,revision:visible.revision},root);
        assert.equal((await call('GET',pricesPath,undefined,dealer)).routes.find(r=>r.model===visible.id).channel,'deepseek');
        const filtered=await call('GET',base+'?channel=qwen&status=settled&model='+visible.id+'&request_id='+requestId,undefined,dealer);
        assert.equal(filtered.items.length,1);
        assert.equal(filtered.items[0].mode,'free');
        assert.equal((await call('GET',requestBillPath+filtered.items[0].id,undefined,dealer)).channel,'qwen');
        assert.equal((await call('GET',requestBillPath+settled.id,undefined,dealer)).channel,'unknown');
        assert.ok((await call('GET',base+'?channel=lingxin',undefined,dealer)).items.some(r=>r.request_id===gatewayId));
        assert.ok((await call('GET',base+'?channel=deepseek',undefined,dealer)).items.some(r=>r.model==='purchase-test-1'));
        const alice=(await db.query("SELECT id FROM accounts WHERE tenant_id='tenant-a' AND upstream_user_id='alice'")).rows[0];
        const wallet=await call('GET','/admin/v1/product/billing?account_id='+alice.id+'&limit=100',undefined,dealer);
        for (const [kind,field,key,param] of [['executions','charged','execution_sort','execution_cursor'],['ledger','amount','ledger_sort','cursor']]) {
          const path='/admin/v1/product/billing?account_id='+alice.id+'&limit=1&'+key+'='+field+':asc';
          const first=(await call('GET',path,undefined,dealer))[kind];
          const second=(await call('GET',path+'&'+param+'='+first.next_cursor,undefined,dealer))[kind];
          assert.ok(first.next_cursor && first.items[0].id !== second.items[0].id);
          assert.equal(Number(first.items[0][field]),Math.min(...wallet[kind].items.map(r=>Number(r[field]))));
          await call('GET',path.replace(':asc',':desc')+'&'+param+'='+first.next_cursor,undefined,{...dealer,status:400});
        }
        const facets='channel=qwen,lingxin&status=settled,released';
        const matches = row=>['qwen','lingxin'].includes(row.channel) && ['settled','released'].includes(row.status);
        const scoped=await call('GET',base+'?'+facets+'&limit=100',undefined,dealer);
        assert.ok(scoped.items.length>1 && scoped.items.every(matches));
        const modelSummary=await call('GET',base+'/summary?'+facets,undefined,dealer);
        assert.equal(Number(modelSummary.model.request_count),scoped.items.length);
        const walletPath='/admin/v1/product/billing?account_id='+alice.id+'&execution_channel=qwen,lingxin&execution_status=settled,released&ledger_kinds=credit,settle';
        for(const extra of ['', '&execution_sort=charged:desc&ledger_sort=amount:asc']) {
          const selected=await call('GET',walletPath+'&limit=1'+extra,undefined,dealer);
          assert.ok(matches(selected.executions.items[0]));
          assert.ok(['credit','settle'].includes(selected.ledger.items[0].kind));
          assert.ok(selected.executions.next_cursor && selected.ledger.next_cursor);
          const next=await call('GET',walletPath+'&limit=1'+extra+'&execution_cursor='+selected.executions.next_cursor+'&cursor='+selected.ledger.next_cursor,undefined,dealer);
          assert.ok(matches(next.executions.items[0]) && next.executions.items[0].id!==selected.executions.items[0].id);
          assert.ok(['credit','settle'].includes(next.ledger.items[0].kind) && next.ledger.items[0].id!==selected.ledger.items[0].id);
        }
        const ordered=base+'?limit=1&sort=prompt_tokens:desc';
        const firstUsage=await call('GET',ordered,undefined,dealer);
        const nextUsage=await call('GET',ordered+'&cursor='+firstUsage.next_cursor,undefined,dealer);
        assert.ok(firstUsage.next_cursor && firstUsage.items[0].id !== nextUsage.items[0].id);
        assert.ok(firstUsage.items[0].usage.prompt_tokens >= (nextUsage.items[0].usage?.prompt_tokens ?? 0));
        const execution=wallet.executions.items.find(x=>x.request_id===requestId);
        assert.equal(execution.usage_id,filtered.items[0].id);
        assert.equal(execution.channel,'qwen');

        const leapDay=base+'?request_id='+requestId+'&date_from=2024-02-29&date_to=2024-02-29';
        for(const [utc,count] of [['2024-02-28T15:59:59Z',0],['2024-02-28T16:00:00Z',1],['2024-02-29T15:59:59Z',1],['2024-02-29T16:00:00Z',0]]){
          await db.query("UPDATE endpoint_model_pilot_billing.executions SET created_at=$2 WHERE tenant_id='tenant-a' AND user_id='alice' AND request_id=$1",[requestId,utc]);
          assert.equal((await call('GET',leapDay,undefined,dealer)).items.length,count);
        }
        for(const filter of ['date_from=2025-02-29','date_to=2025-13-01','date_from=2024-03-01&date_to=2024-02-29'])
          await call('GET',base+'?'+filter,undefined,{...dealer,status:400,code:'invalid_date'});
      });
    } finally {mock.mock.restore();}
  });
});
