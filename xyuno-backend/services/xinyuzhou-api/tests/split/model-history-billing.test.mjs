import pg from "pg";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { endpointFixture } from "../helpers/endpoint-fixture.mjs";
// Keep a dedicated database namespace on the local TCP PostgreSQL instance.
// The shared pilot helper requires a Unix socket; this fixture uses loopback TCP.
async function tcpDatabase() {
  const admin = new pg.Client({ host: "127.0.0.1", database: "postgres" });
  await admin.connect();
  const database = "model_history_billing_" + randomUUID().replaceAll("-", "");
  try {
    await admin.query("CREATE DATABASE " + database + " TEMPLATE template0");
  } catch (error) {
    await admin.end();
    throw error;
  }
  return {
    config: { host: "127.0.0.1", database },
    close: async () => {
      try {
        await admin.query("DROP DATABASE " + database);
      } finally {
        await admin.end();
      }
    },
  };
}

test("historical model billing preserves public ID, price snapshot and tenant isolation over Business HTTP", async (t) => {
  const previous = process.env.XYUNO_SPLIT_ENDPOINTS;
  process.env.XYUNO_SPLIT_ENDPOINTS = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.XYUNO_SPLIT_ENDPOINTS;
    else process.env.XYUNO_SPLIT_ENDPOINTS = previous;
  });
  assert.ok(
    !process.env.XYUNO_ENDPOINT_DATA_SEED &&
      !process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE,
  );
  const { call, db } = await endpointFixture(t, "model_history", {
    createTestDatabase: tcpDatabase,
  });
  const s = "endpoint_model_history_billing",
    base = "/admin/v1/product/model-usage",
    dealer = { actor: "dealer" },
    root = { actor: "root" };
  const detail = (id, actor = dealer) =>
    call(
      "GET",
      "/admin/v1/product/billing/request?usage_id=" + id,
      undefined,
      actor,
    );
  await db.query(
    `INSERT INTO ${s}.prices(model,mode,input_price,output_price,max_charge) VALUES ('qwen-real','tokens',1000,2000,100),('qwen38-flash','tokens',9,9,100)`,
  );
  const request = randomUUID();
  for (const tenant of ["tenant-a", "tenant-b"]) {
    await db.query(`SELECT ${s}.adjust($1,'alice','credit',1000,'test')`, [
      tenant,
    ]);
    for (const [key, model, status] of [
      [request, "qwen-real", "success"],
      ["released", "qwen-real", "failed"],
      ["current", "qwen38-flash", "success"],
    ]) {
      assert.equal(
        (
          await db.query(
            `SELECT ${s}.reserve($1,'alice',$2,'history',$3,0) result`,
            [tenant, key, model],
          )
        ).rows[0].result.ok,
        true,
      );
      assert.equal(
        (
          await db.query(
            `SELECT ${s}.finish($1,'alice',$2,$3,0,$4,NULL,$5) result`,
            [
              tenant,
              key,
              status,
              JSON.stringify({
                prompt_tokens: 20,
                completion_tokens: 6,
                total_tokens: 26,
              }),
              status === "failed" ? "test_failure" : "",
            ],
          )
        ).rows[0].result.ok,
        true,
      );
    }
  }
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int n FROM model_routes WHERE id='qwen-real'",
      )
    ).rows[0].n,
    0,
  );
  const rows = (await call("GET", base + "?model=qwen-real", undefined, dealer))
    .items;
  assert.equal(rows.length, 2);
  const settled = rows.find((r) => r.status === "settled"),
    released = rows.find((r) => r.status === "released");
  assert.ok(settled && released);
  const snapshot = await detail(settled.id);
  assert.equal(snapshot.model, "qwen-real");
  assert.equal(snapshot.model_version, null);
  assert.equal(snapshot.supplier_cost, null);
  assert.equal(snapshot.currency, null);
  assert.equal(snapshot.account_id, null, "ledger-only historical user has no product account");
  assert.ok(snapshot.ledger.every(row => typeof row.id === "string"));
  assert.equal(Number(snapshot.charged), 32);
  assert.equal(Number(snapshot.price.input_price), 1000);
  assert.deepEqual(
    snapshot.ledger.map((r) => r.kind),
    ["reserve", "settle"],
  );
  const releasedSnapshot = await detail(released.id);
  assert.deepEqual(
    releasedSnapshot.ledger.map((r) => r.kind),
    ["reserve", "release"],
  );
  assert.equal(Number(releasedSnapshot.charged), 0);
  assert.equal(Number(releasedSnapshot.released), 100);
  const persistedHistory = async () => (await db.query(
    `SELECT to_jsonb(e) execution, (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM ${s}.entries l WHERE l.tenant_id=e.tenant_id AND l.user_id=e.user_id AND l.metadata->>'request_id'=e.request_id) ledger FROM ${s}.executions e WHERE e.model='qwen-real' ORDER BY tenant_id,request_id`,
  )).rows;
  const historicalRows = await persistedHistory();
  const original = historicalRows.find(r => r.execution.tenant_id === 'tenant-a' && r.execution.request_id === request);
  assert.deepEqual(snapshot.ledger.map(r => r.id).sort(), original.ledger.map(r => String(r.id)).sort());
  // Prices are microcredits per 1,000 tokens; 1 point = 1,000,000 microcredits.
  await db.query(`UPDATE ${s}.prices SET input_price=2000,output_price=3000,revision=revision+1 WHERE model='qwen-real'`);
  const nextRequest = randomUUID();
  const usage = {prompt_tokens:20,completion_tokens:6,total_tokens:26};
  const reserve = () => db.query(`SELECT ${s}.reserve('tenant-a','alice',$1,'history','qwen-real',0) result`, [nextRequest]);
  const finish = () => db.query(`SELECT ${s}.finish('tenant-a','alice',$1,'success',0,$2,NULL,'') result`, [nextRequest,JSON.stringify(usage)]);
  assert.equal((await reserve()).rows[0].result.ok,true);
  assert.equal((await finish()).rows[0].result.ok,true);
  const nextRows = (await call('GET',base+'?model=qwen-real',undefined,dealer)).items;
  const next = await detail(nextRows.find(r => r.request_id === nextRequest).id);
  assert.equal(Number(next.charged),58);
  const nextExecution = (await persistedHistory()).find(r => r.execution.request_id === nextRequest).execution;
  assert.deepEqual(nextExecution.usage,usage);
  assert.equal(Number(nextExecution.price.input_price),2000);
  assert.equal(Number(nextExecution.price.output_price),3000);
  assert.equal(Number(nextExecution.cost_microcredits),58);
  assert.equal(original.execution.model_version, null, "legacy reservation has no invented publication version");
  assert.equal(nextExecution.model_version, null);
  assert.deepEqual(original.execution.usage,usage);
  assert.equal(Number(original.execution.cost_microcredits),32);
  assert.equal(Number(next.price.revision),Number(snapshot.price.revision)+1);
  const financialState = async () => (await db.query(`SELECT (SELECT jsonb_agg(to_jsonb(w)) FROM ${s}.wallets w) wallets,(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM ${s}.entries l) entries`)).rows;
  const money = await financialState();
  assert.equal((await reserve()).rows[0].result.ok,true);
  assert.equal((await finish()).rows[0].result.replay,true);
  assert.deepEqual(await financialState(),money);
  assert.deepEqual(await detail(settled.id),snapshot);
  for (const row of historicalRows) assert.deepEqual((await persistedHistory()).find(r => r.execution.tenant_id===row.execution.tenant_id && r.execution.request_id===row.execution.request_id),row);
  await db.query(
    `UPDATE ${s}.prices SET input_price=7000000,output_price=8000000 WHERE model='qwen-real'`,
  );
  assert.deepEqual(
    await detail(settled.id),
    snapshot,
    "settled historical fields retain their reservation snapshot",
  );
  assert.deepEqual(
    await detail(released.id),
    releasedSnapshot,
    "released historical fields retain their reservation snapshot",
  );
  await db.query(`DELETE FROM ${s}.prices WHERE model='qwen-real'`);
  assert.deepEqual(
    await detail(settled.id),
    snapshot,
    "settled historical fields retain their reservation snapshot",
  );
  assert.deepEqual(
    await detail(released.id),
    releasedSnapshot,
    "released historical fields retain their reservation snapshot",
  );
  const all = (await call("GET", base, undefined, root)).items;
  assert.equal(
    all.length,
    7,
    "joins do not multiply same-user/request cross-tenant rows",
  );
  const other = all.find(
    (r) => r.tenant_id === "tenant-b" && r.request_id === request,
  );
  assert.ok(other);
  await detail(other.id, { ...dealer, status: 404 });
  await call("GET", base + "?tenant_id=tenant-b", undefined, {
    ...dealer,
    status: 403,
  });
  const summary = await call("GET", base + "/summary", undefined, dealer);
  assert.equal(Number(summary.model.request_count), 4);
  assert.ok(summary.daily_pricing.length > 0);
  for (const group of summary.daily_pricing) {
    assert.equal(group.model_version, null);
    assert.equal(group.supplier_cost, null);
    assert.equal(group.currency, null);
    assert.equal(Number(group.supplier_cost_known_calls), 0);
    assert.equal(Number(group.supplier_cost_unknown_calls), Number(group.calls));
  }
  assert.ok(summary.daily_pricing.some(row => Number(row.charged_points) > 0), "unknown supplier cost does not erase charged points");
  assert.deepEqual(
    summary.by_model.map((r) => [r.key, Number(r.request_count)]).sort(),
    [
      ["qwen-real", 3],
      ["qwen38-flash", 1],
    ],
  );
  // Shanghai natural day includes midnight and the last microsecond, excludes next midnight.
  for (const [key, at] of [[request,'2026-12-01T16:00:00Z'],['released','2026-12-02T15:59:59.999999Z'],[nextRequest,'2026-12-02T16:00:00Z']])
    await db.query(`UPDATE ${s}.executions SET created_at=$1 WHERE tenant_id='tenant-a' AND user_id='alice' AND request_id=$2`,[at,key]);
  const day = await call('GET',base+'?model=qwen-real&date_from=2026-12-02&date_to=2026-12-02',undefined,dealer);
  assert.deepEqual(day.items.map(r => r.request_id).sort(),[request,'released'].sort());

  // Controlled provider evidence supplements the real ledger reservations above.
  // Fixed purchase rates are money per million tokens, independent of points.
  const account = (await db.query(`INSERT INTO accounts(id,tenant_id,upstream_user_id)
    VALUES ('cost-alice','tenant-a','alice') ON CONFLICT(tenant_id,upstream_user_id)
    DO UPDATE SET display=accounts.display RETURNING id`)).rows[0].id;
  const supplier=await call('POST','/admin/v1/providers',{name:'cost-fixture',base_url:'http://127.0.0.1:9/v1',api_key:'fixture-only'},root);
  const route=await call('POST','/admin/v1/models',{id:'cost-fixture-route',provider_id:supplier.id,upstream_model:'supplier-private-model',context_tokens:4096,output_tokens:32,output_parameter:'max_tokens',enabled:false,allowed_tenants:['tenant-a'],allowed_configurations:['test']},root);
  const routeId=route.id;
  for (const currency of ['CNY','USD'])
    await db.query("INSERT INTO procurement_accounts(id,name,vendor,unit,threshold) VALUES($1,$1,'qwen',$2,0)",['cost-'+currency,currency]);
  const cases = [
    ['positive','CNY',2,2,4,undefined,0.000064],
    ['zero','CNY',0,0,0,undefined,0],
    ['cached-zero','CNY',2,1,4,0,0.000064],
    ['cached-positive','CNY',2,1,4,10,0.000054],
    ['cache-missing','CNY',2,1,4,undefined,null],
    ['cache-conflict','CNY',2,1,4,10,null],
    ['dollars','USD',2,2,4,undefined,0.000064],
  ];
  for (const [key,currency,input,cached,output,cache,expected] of cases) {
    const evidence={...usage,...(cache===undefined?{}:{cached_tokens:cache})};
    await db.query(`SELECT ${s}.reserve('tenant-a','alice',$1,'cost','qwen38-flash',0)`,[key]);
    await db.query(`SELECT ${s}.finish('tenant-a','alice',$1,'success',0,$2,NULL,'')`,[key,JSON.stringify(evidence)]);
    const rate = (await db.query(`INSERT INTO procurement_rates(account_id,model,input_rate,cached_rate,output_rate,call_rate)
      VALUES($1,'supplier-private-model',$2,$3,$4,0) RETURNING id`,['cost-'+currency,input,cached,output])).rows[0].id;
    await db.query(`INSERT INTO provider_executions(account_id,request_id,fingerprint,route_id,configuration_id,reservation,status)
      VALUES($1,$2,'cost',$3,'test','{}','completed')`,[account,key,routeId]);
    await db.query(`INSERT INTO procurement_calls(user_account,request_id,account_id,model,rate_id)
      VALUES($1,$2,$3,'supplier-private-model',$4)`,[account,key,'cost-'+currency,rate]);
    if (key==='cache-conflict')
      await db.query(`INSERT INTO gateway_token_observations(account_id,request_id,usage,reported_fields)
        VALUES($1,$2,$3,'{}')`,[account,key,JSON.stringify({...usage,cached_tokens:5})]);
    const item=(await call('GET',base+'?request_id='+key,undefined,dealer)).items.find(row=>row.request_id===key);
    assert.ok(item,key);
    const result=await detail(item.id);
    assert.equal(result.currency,currency,key);
    assert.equal(result.supplier_cost===null?null:Number(result.supplier_cost),expected,key);
    assert.ok(Number(result.charged)>0,'points remain charged even when supplier rate is zero or unknown');
  }
  const costs=await call('GET',base+'/summary',undefined,dealer);
  const groups=costs.daily_pricing.filter(row=>row.model_id==='qwen38-flash'&&row.currency!==null);
  assert.equal(groups.length,2,'currencies remain separate');
  const cny=groups.find(row=>row.currency==='CNY');
  assert.equal(Number(cny.calls),6);
  assert.equal(Number(cny.supplier_cost_known_calls),4);
  assert.equal(Number(cny.supplier_cost_unknown_calls),2);
  assert.equal(cny.supplier_cost,null,'partial known cost is not presented as a complete total');
  assert.equal(Number(groups.find(row=>row.currency==='USD').supplier_cost),0.000064);

});
