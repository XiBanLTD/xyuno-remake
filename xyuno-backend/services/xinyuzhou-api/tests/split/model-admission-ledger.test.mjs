import { PgModelPriceTickets } from '../../src/data/model-price-tickets.js';
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { createHash } from "node:crypto";
import { snapshotStore } from "../../src/data/model-sync.js";
import { synchronizeModels } from "../../src/business/model-sync.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { endpointFixture } from "../helpers/endpoint-fixture.mjs";
import routes from "../fixtures/model-pilot/routes.mjs";
async function tcpDatabase() {
  const admin = new pg.Client({ host: "127.0.0.1", database: "postgres" });
  await admin.connect();
  const database = "admission_ledger_" + randomUUID().replaceAll("-", "");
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

test("published admission gates Client HTTP and actual sandbox ledger", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "admission-bindings-"));
  const bindingFile = join(directory, "bindings.json");
  const previousBindings = process.env.MODEL_PROVIDER_BINDINGS_FILE;
  process.env.MODEL_PROVIDER_BINDINGS_FILE = bindingFile;
  const bindings = [];
  const writeBindings = (rows = bindings) => writeFileSync(bindingFile, JSON.stringify(rows));
  writeBindings();
  t.after(() => {
    if (previousBindings === undefined) delete process.env.MODEL_PROVIDER_BINDINGS_FILE;
    else process.env.MODEL_PROVIDER_BINDINGS_FILE = previousBindings;
    rmSync(directory, { recursive: true, force: true });
  });
  const previousSplit = process.env.XYUNO_SPLIT_ENDPOINTS;
  process.env.XYUNO_SPLIT_ENDPOINTS = "1";
  t.after(() => {
    if (previousSplit === undefined) delete process.env.XYUNO_SPLIT_ENDPOINTS;
    else process.env.XYUNO_SPLIT_ENDPOINTS = previousSplit;
  });
  assert.ok(
    !process.env.XYUNO_ENDPOINT_DATA_SEED &&
      !process.env.XYUNO_ENDPOINT_SCHEMA_ARCHIVE,
    "Pilot requires a fresh disposable cluster",
  );
  const usage = { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 };
  const calls = [];
  const lingxin = "qwen3.7-plus";
  const moderation = Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
    const body=await request.json();
    return Response.json({code:'ok',data:{allowed:true,operation_id:body.operation_id,direction:body.direction}});
  }});
  t.after(()=>moderation.stop(true));
  const fixture = await endpointFixture(t, "model_pilot", {
    inferenceModerationPeer:{origin:moderation.url.origin,token:'fixture-moderation-token-123456789012345',timeoutMs:2000},
    useRuntimeInference: true,
    createTestDatabase: tcpDatabase,
    modelSync: {
      target: { tenant_id: "tenant-a", node_id: "ledger" },
      start: () => async () => {},
    },
    async upstreamHandler(req, res) {
      const route = routes.find(
        (r) => req.url === "/" + r.provider + "/v1/chat/completions",
      );
      const gateway = [
        "/internal/v1/external/reserve",
        "/internal/v1/external/finish",
        "/internal/v1/inference",
      ];
      if (!route && !gateway.includes(req.url)) return false;
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const reply = (value, status = 200) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
        return true;
      };
      if (route) {
        assert.equal(
          req.headers.authorization,
          "Bearer fixture-" + route.provider,
        );
        assert.equal(body.model, route.upstream_model);
        assert.equal(body[route.output_parameter], 32);
        assert.equal(body.stream, false);
        calls.push(body.model);
        return reply({
          choices: [
            { message: { content: route.provider }, finish_reason: "stop" },
          ],
          usage,
        });
      }
      assert.equal(req.headers.authorization, "Bearer " + fixture.tokens.alice);
      if (req.url === "/internal/v1/inference") {
        assert.equal(body.model, lingxin);
        calls.push(lingxin);
        return reply({
          choices: [{ message: { content: "灵芯" }, finish_reason: "stop" }],
        });
      }
      // Stand in for the gateway process, exercising the same PostgreSQL ledger functions.
      const owner = fixture.identities.get(fixture.tokens.alice);
      const key = [
        owner.tenant_id,
        owner.user_id,
        req.headers["idempotency-key"],
      ];
      if (req.url.endsWith("/reserve")) {
        const { rows } = await fixture.db.query(
          "SELECT endpoint_model_pilot_billing.reserve($1,$2,$3,$4,$5,$6) AS result",
          [
            ...key,
            JSON.stringify(body.model),
            body.model,
            body.messages
              .map((m) => m.content.length)
              .reduce((a, b) => a + b, 0),
          ],
        );
        const reservation = rows[0].result;
        if (!reservation.ok)
          return reply({ error: { code: reservation.code } }, reservation.http);
        return reply({ request: { status: "running" } });
      }
      const { rows } = await fixture.db.query(
        "SELECT endpoint_model_pilot_billing.finish($1,$2,$3,$4,$5,$6,NULL,$7) AS result",
        [
          ...key,
          body.error_code === "provider_result_unknown"
            ? "unknown"
            : body.error_code
              ? "failed"
              : "success",
          body.text?.length ?? null,
          body.usage ? JSON.stringify(body.usage) : null,
          body.error_code || "",
        ],
      );
      assert.ok(rows[0].result.ok);
      return reply({ status: "completed" });
    },
  });
  const { call, db, upstream } = fixture;
  const published = [];
  const root = { actor: "root" };
  const chat = (model) => ({
    model,
    messages: [{ role: "user", content: "测试" }],
  });
  await db.query(
    "SELECT endpoint_model_pilot_billing.adjust('tenant-a','alice','pilot-credit',1000,'test')",
  );
  for (const route of routes) {
    const provider = await call(
      "POST",
      "/admin/v1/providers",
      {
        name: route.provider,
        base_url: upstream + "/" + route.provider + "/v1",
        api_key: "fixture-" + route.provider,
        concurrency_limit: 1,
      },
      root,
    );
    const model = await call(
      "POST",
      "/admin/v1/models",
      {
        id: route.id,
        provider_id: provider.id,
        upstream_model: route.upstream_model,
        context_tokens: 4096,
        output_tokens: 32,
        output_parameter: route.output_parameter,
        allowed_tenants: ["tenant-a"],
        allowed_configurations: ["test"],
        enabled: false,
      },
      root,
    );
    await call(
      "POST",
      "/admin/v1/product/prices",
      {
        model: route.id,
        mode: "tokens",
        revision: 0,
        enabled: true,
        input_price: route.input_price,
        output_price: route.output_price,
        max_charge: 100,
      },
      root,
    );
    await call(
      "PATCH",
      "/admin/v1/models/" + route.id,
      { revision: model.revision, enabled: true },
      root,
    );
    const credential_ref = "fixture-ref-" + route.provider;
    bindings.push({ provider_id: provider.id, credential_ref, provider_revision: Number((await db.query("SELECT revision FROM model_providers WHERE id=$1", [provider.id])).rows[0].revision), base_url: upstream + "/" + route.provider + "/v1" });
    writeBindings();
    published.push({
      binding_digest: createHash("sha256").update(JSON.stringify([provider.id, credential_ref])).digest("hex"),
      id: route.id,
      provider_id: provider.id,
      upstream_model: route.upstream_model,
      display_name: route.id,
      version: 1,
      context_tokens: 4096,
      output_tokens: 32,
      thinking_levels: [],
      pricing_ref: `price:${route.id}:1`,
      guardrail_policy_ref: "test",
      permissions: [{ configuration_ids: ["test"], capabilities: ["text"] }],
    });
  }
  const target = { tenant_id: "tenant-a", node_id: "ledger" };
  const store = await snapshotStore(db.pool, db.schema, target);
  let sequence = 0;
  async function publish(models, publicationTarget = target) {
    sequence++;
    const payload = JSON.stringify({
      ...publicationTarget,
      sequence: String(sequence),
      models,
    });
    const event = {
      event_id: randomUUID(),
      sequence: String(sequence),
      digest: createHash("sha256").update(payload).digest("hex"),
      emergency: !models.length,
    };
    await synchronizeModels(
      publicationTarget,
      {
        latest: async () => ({ event }),
        snapshot: async () => ({ payload }),
        acknowledge: async () => ({
          ok: true,
          lease_expires_at: new Date(Date.now() + 30000).toISOString(),
        }),
      },
      publicationTarget === target ? store : await snapshotStore(db.pool, db.schema, publicationTarget),
    );
  }
  const alias = "same-upstream-alias";
  await call(
    "POST",
    "/admin/v1/models",
    {
      id: alias,
      provider_id: published[0].provider_id,
      upstream_model: published[0].upstream_model,
      context_tokens: 4096,
      output_tokens: 32,
      output_parameter: routes[0].output_parameter,
      allowed_tenants: ["tenant-a"],
      allowed_configurations: ["test"],
      enabled: true,
    },
    root,
  );
  await publish(published);
  await call("POST", "/v1/chat/completions", chat(alias), {
    status: 403,
    code: "model_not_available",
  });
  assert.equal((await call("GET", "/v1/models")).data.length, routes.length);
  assert.equal(
    (await call("GET", "/api/v1/models")).items.length,
    routes.length,
  );
  const key = randomUUID();
  for (let i = 0; i < 2; i++)
    await call("POST", "/v1/chat/completions", chat(routes[0].id), { key });
  assert.equal(calls.length, 1);
  const ledger = async () =>
    (
      await db.query(
        "SELECT * FROM endpoint_model_pilot_billing.executions ORDER BY request_id",
      )
    ).rows;
  let before = await ledger();
  assert.equal(before.length, 1);
  assert.equal(before[0].status, "settled");
  assert.equal(String(before[0].charged), "32");
  assert.equal(String(before[0].reserved), "100");
  assert.equal((await db.query("SELECT count(*)::int n FROM endpoint_model_pilot_billing.model_request_price_bindings")).rows[0].n,0);
  for (const state of ["missing", "digest", "url", "revision"]) {
    if (state === "missing") writeBindings([]);
    if (state === "digest") {
      await publish(published.map(model => ({ ...model, binding_digest: "0".repeat(64) })));
    }
    if (state === "url") writeBindings(bindings.map(binding => ({ ...binding, base_url: binding.base_url + "/drift" })));
    if (state === "revision") writeBindings(bindings.map(binding => ({ ...binding, provider_revision: binding.provider_revision + 1 })));
    assert.deepEqual((await call("GET", "/v1/models")).data, [], state);
    assert.deepEqual((await call("GET", "/api/v1/models")).items, [], state);
    for (const requestKey of [key, randomUUID()])
      await call("POST", "/v1/chat/completions", chat(routes[0].id), {
        key: requestKey, status: 403, code: "model_not_available",
      });
    assert.equal(calls.length, 1, state);
    assert.deepEqual(await ledger(), before, state);
    writeBindings();
    await publish(published);
    for (const path of ["/v1/models", "/api/v1/models"]) {
      const visible = JSON.stringify(await call("GET", path));
      for (const field of ["binding_digest", "credential_ref", "base_url", "credential", "fixture-"])
        assert.ok(!visible.includes(field), field);
    }
  }
  await call("POST", "/v1/chat/completions", chat(routes[0].id), { key });
  assert.equal(calls.length, 1);
  assert.deepEqual(await ledger(), before);
  await call("POST", "/v1/chat/completions", chat(routes[0].id), { key: randomUUID() });
  assert.equal(calls.length, 2);
  before = await ledger();
  assert.equal(before.length, 2);
  // Another node may already authorize the new price. This node must still
  // reject its own old publication, and cannot borrow that node's authority.
  await db.query('UPDATE endpoint_model_pilot_billing.prices SET revision=revision+1 WHERE model=$1',[routes[0].id]);
  await publish(published.map(model=>model.id===routes[0].id?{...model,pricing_ref:`price:${model.id}:2`}:model),{...target,node_id:'new-price-node'});
  await call('POST','/v1/chat/completions',chat(routes[0].id),{key:randomUUID(),status:409,code:'managed_model_price_unavailable'});
  assert.equal(calls.length,2);
  assert.deepEqual(await ledger(),before);
  const accountId=(await db.query("SELECT id FROM accounts WHERE tenant_id='tenant-a' AND upstream_user_id='alice'")).rows[0].id;
  const otherNodeTickets=new PgModelPriceTickets(db,'new-price-node','endpoint_model_pilot_billing');
  assert.equal(await otherNodeTickets.authorize(accountId,'tenant-a',before[0].request_id,before[0].model,`price:${before[0].model}:2`),true);
  const crossNodeReplay=(await db.query('SELECT endpoint_model_pilot_billing.reserve($1,$2,$3,$4,$5,$6) v',[before[0].tenant_id,before[0].user_id,before[0].request_id,before[0].fingerprint,before[0].model,before[0].input_characters])).rows[0].v;
  assert.equal(crossNodeReplay.replay,true);
  assert.deepEqual(await ledger(),before);
  await publish([]);
  assert.deepEqual((await call("GET", "/v1/models")).data, []);
  assert.deepEqual((await call("GET", "/api/v1/models")).items, []);
  for (const model of [...routes.map((r) => r.id), alias, "qwen3.7-plus"]) {
    for (const requestKey of [key, randomUUID()])
      await call("POST", "/v1/chat/completions", chat(model), {
        key: requestKey,
        status: 403,
        code: "model_not_available",
      });
  }
  assert.equal(calls.length, 2);
  assert.deepEqual(await ledger(), before);
});
