import { createServer } from "node:http";
import { ModerationService } from "../../src/business/moderation/service.js";
import { PgModelPriceTickets } from "../../src/data/model-price-tickets.js";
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
import pilotRoutes from "../fixtures/model-pilot/routes.mjs";
// Keep the M08 billing and admission scenarios, adding a real 1212 thinking
// model beside a route with no thinking capability.
const routes = pilotRoutes.map((route, index) => ({...route,
  ...(index === 0 ? {upstream_model: "qwen4-max", level: "high",
    levels: ["none", "minimal", "low", "medium", "high", "xhigh", "max"]} : {levels: []}),
}));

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

test("published admission and M09 thinking gate Client HTTP and actual sandbox ledger", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "admission-bindings-"));
  const bindingFile = join(directory, "bindings.json");
  const previousBindings = process.env.MODEL_PROVIDER_BINDINGS_FILE;
  process.env.MODEL_PROVIDER_BINDINGS_FILE = bindingFile;
  const bindings = [];
  const writeBindings = (rows = bindings) =>
    writeFileSync(bindingFile, JSON.stringify(rows));
  writeBindings();
  t.after(() => {
    if (previousBindings === undefined)
      delete process.env.MODEL_PROVIDER_BINDINGS_FILE;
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
  let upstreamGate;
  const lingxin = "qwen3.7-plus";
  const audits = [];
  const checks = [];
  let rejectDirection;
  const moderationService = new ModerationService(
    [{ref: "test", mode: "enforce", version: "m12-ledger-1"}],
    {check: async (input) => ({suggestion: input.direction === rejectDirection ? "block" : "pass", request_id: input.operation_id, labels: [], risk_level: "R0"})},
    {save: async (record) => { audits.push(record); }},
  );
  const moderation = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    checks.push(body);
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        code: "ok",
        data: await moderationService.check(body),
      }),
    );
  });
  await new Promise((resolve) => moderation.listen(0, "127.0.0.1", resolve));
  const moderationOrigin = `http://127.0.0.1:${moderation.address().port}`;
  t.after(
    () =>
      new Promise((resolve) => {
        moderation.close(resolve);
        moderation.closeAllConnections();
      }),
  );
  const fixture = await endpointFixture(t, "model_pilot", {
    inferenceModerationPeer: {
      origin: moderationOrigin,
      token: "fixture-moderation-token-123456789012345",
      timeoutMs: 2000,
    },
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
        if (route.level) {
          assert.equal(body.enable_thinking, route.level !== "none");
          assert.equal(body.reasoning_effort, route.level);
        } else {
          assert.equal(Object.hasOwn(body, "enable_thinking"), false);
          assert.equal(Object.hasOwn(body, "reasoning_effort"), false);
        }
        calls.push(body.model);
        if (upstreamGate) {
          upstreamGate.entered();
          await upstreamGate.release;
        }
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
    bindings.push({
      provider_id: provider.id,
      credential_ref,
      provider_revision: Number(
        (
          await db.query("SELECT revision FROM model_providers WHERE id=$1", [
            provider.id,
          ])
        ).rows[0].revision,
      ),
      base_url: upstream + "/" + route.provider + "/v1",
    });
    writeBindings();
    published.push({
      binding_digest: createHash("sha256")
        .update(JSON.stringify([provider.id, credential_ref]))
        .digest("hex"),
      id: route.id,
      provider_id: provider.id,
      upstream_model: route.upstream_model,
      display_name: route.id,
      version: 1,
      context_tokens: 4096,
      output_tokens: 32,
      thinking_levels: route.levels,
      ...(route.level ? {thinking_level: route.level} : {}),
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
      publicationTarget === target
        ? store
        : await snapshotStore(db.pool, db.schema, publicationTarget),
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
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int n FROM endpoint_model_pilot_billing.model_request_price_bindings",
      )
    ).rows[0].n,
    0,
  );
  for (const state of ["missing", "digest", "url", "revision"]) {
    if (state === "missing") writeBindings([]);
    if (state === "digest") {
      await publish(
        published.map((model) => ({
          ...model,
          binding_digest: "0".repeat(64),
        })),
      );
    }
    if (state === "url")
      writeBindings(
        bindings.map((binding) => ({
          ...binding,
          base_url: binding.base_url + "/drift",
        })),
      );
    if (state === "revision")
      writeBindings(
        bindings.map((binding) => ({
          ...binding,
          provider_revision: binding.provider_revision + 1,
        })),
      );
    assert.deepEqual((await call("GET", "/v1/models")).data, [], state);
    assert.deepEqual((await call("GET", "/api/v1/models")).items, [], state);
    for (const requestKey of [key, randomUUID()])
      await call("POST", "/v1/chat/completions", chat(routes[0].id), {
        key: requestKey,
        status: 403,
        code: "model_not_available",
      });
    assert.equal(calls.length, 1, state);
    assert.deepEqual(await ledger(), before, state);
    writeBindings();
    await publish(published);
    for (const path of ["/v1/models", "/api/v1/models"]) {
      const visible = JSON.stringify(await call("GET", path));
      for (const field of [
        "binding_digest",
        "credential_ref",
        "base_url",
        "credential",
        "fixture-",
      ])
        assert.ok(!visible.includes(field), field);
    }
  }
  await call("POST", "/v1/chat/completions", chat(routes[0].id), { key });
  assert.equal(calls.length, 1);
  assert.deepEqual(await ledger(), before);
  await call("POST", "/v1/chat/completions", chat(routes[0].id), {
    key: randomUUID(),
  });
  assert.equal(calls.length, 2);
  before = await ledger();
  assert.equal(before.length, 2);
  // Another node may already authorize the new price. This node must still
  // reject its own old publication, and cannot borrow that node's authority.
  await db.query(
    "UPDATE endpoint_model_pilot_billing.prices SET revision=revision+1 WHERE model=$1",
    [routes[0].id],
  );
  await publish(
    published.map((model) =>
      model.id === routes[0].id
        ? { ...model, pricing_ref: `price:${model.id}:2` }
        : model,
    ),
    { ...target, node_id: "new-price-node" },
  );
  await call("POST", "/v1/chat/completions", chat(routes[0].id), {
    key: randomUUID(),
    status: 409,
    code: "managed_model_price_unavailable",
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(await ledger(), before);
  const accountId = (
    await db.query(
      "SELECT id FROM accounts WHERE tenant_id='tenant-a' AND upstream_user_id='alice'",
    )
  ).rows[0].id;
  const otherNodeTickets = new PgModelPriceTickets(
    db,
    "new-price-node",
    "endpoint_model_pilot_billing",
  );
  assert.equal(
    await otherNodeTickets.authorize(
      accountId,
      "tenant-a",
      before[0].request_id,
      before[0].model,
      `price:${before[0].model}:2`,
    ),
    true,
  );
  const crossNodeReplay = (
    await db.query(
      "SELECT endpoint_model_pilot_billing.reserve($1,$2,$3,$4,$5,$6) v",
      [
        before[0].tenant_id,
        before[0].user_id,
        before[0].request_id,
        before[0].fingerprint,
        before[0].model,
        before[0].input_characters,
      ],
    )
  ).rows[0].v;
  assert.equal(crossNodeReplay.replay, true);
  assert.deepEqual(await ledger(), before);
  const financialState = async () => ({
    wallets: (await db.query("SELECT *, balance-held AS available FROM endpoint_model_pilot_billing.wallets ORDER BY tenant_id,user_id")).rows,
    entries: (await db.query("SELECT * FROM endpoint_model_pilot_billing.entries ORDER BY id")).rows,
  });
  const moneyBeforeWithdrawal = await financialState();
  assert.equal(String(moneyBeforeWithdrawal.wallets[0].available), "936");
  assert.equal(String(moneyBeforeWithdrawal.wallets[0].held), "0");
  await publish([]);
  await Promise.all(Array.from({ length: 12 }, (_, i) =>
    call("POST", "/v1/chat/completions", chat(i % 2 ? alias : routes[0].id), {
      key: i < 4 ? key : randomUUID(), status: 403, code: "model_not_available",
    })));
  assert.deepEqual(await financialState(), moneyBeforeWithdrawal);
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
  assert.deepEqual(await financialState(), moneyBeforeWithdrawal);
  // This request reaches the provider before withdrawal, without a timing sleep.
  await publish(published);
  let enter;
  let release;
  const arrived = new Promise((resolve) => { enter = resolve; });
  upstreamGate = { entered: enter, release: new Promise((resolve) => { release = resolve; }) };
  const inFlightKey = randomUUID();
  const inFlight = call("POST", "/v1/chat/completions", chat(routes[1].id), { key: inFlightKey });
  let timeout;
  try {
    await Promise.race([arrived, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("provider entry timed out")), 5000);
    })]);
    clearTimeout(timeout);
    const reserved = await ledger();
    assert.equal(reserved.length, 3);
    assert.equal(reserved.find((row) => row.request_id === inFlightKey).status, "reserved");
    const held = await financialState();
    assert.equal(String(held.wallets[0].balance), "936");
    assert.equal(String(held.wallets[0].held), "100");
    assert.equal(String(held.wallets[0].available), "836");
    await publish([]);
    await call("POST", "/v1/chat/completions", chat(routes[1].id), {
      key: randomUUID(), status: 403, code: "model_not_available",
    });
    assert.deepEqual(await ledger(), reserved);
    assert.deepEqual(await financialState(), held);
    assert.equal(calls.length, 3);
  } finally {
    clearTimeout(timeout);
    release();
    upstreamGate = undefined;
    await inFlight;
  }
  const final = await ledger();
  for (const original of before)
    assert.deepEqual(final.find((row) => row.request_id === original.request_id), original);
  const completed = final.find((row) => row.request_id === inFlightKey);
  assert.equal(completed.status, "settled");
  assert.equal(String(completed.charged), "58");
  const finalMoney = await financialState();
  assert.equal(String(finalMoney.wallets[0].available), "878");
  assert.equal(String(finalMoney.wallets[0].held), "0");
  assert.equal(finalMoney.entries.length, moneyBeforeWithdrawal.entries.length + 2);
  assert.deepEqual(finalMoney.entries.slice(0, -2), moneyBeforeWithdrawal.entries);
  await call("POST", "/v1/chat/completions", chat(routes[1].id), {
    key: inFlightKey, status: 403, code: "model_not_available",
  });
  assert.deepEqual(await ledger(), final);
  assert.deepEqual(await financialState(), finalMoney);
  assert.equal(calls.length, 3);
  t.diagnostic("in-flight: provider entered before withdrawal; HTTP 200 after release; charged 58 once; available 878, held 0, entries 7, upstream 3; replay after withdrawal 403");
  t.diagnostic(JSON.stringify({ phase: "completed-before-in-flight", upstreamCalls: 2, executions: before.length, available: "936", held: "0", entries: moneyBeforeWithdrawal.entries.map(({kind, amount, held_change}) => ({kind, amount, held_change})) }));
  // An illegal 1212 level cannot replace the current publication or reach
  // the supplier, even when the payload digest itself is valid.
  await assert.rejects(publish(published.map(model => model.id === routes[0].id
    ? {...model, thinking_level: "ultra"} : model)));
  assert.equal(calls.length, 3);
  assert.deepEqual(await ledger(), final);

  // A new published version changes the actual provider request; cached request
  // IDs above remain idempotent and never create a second supplier call.
  assert.ok(final.every(row => Number(row.model_version) === 1));
  routes[0].level = "none";
  await publish(published.map(model => model.id === routes[0].id
    ? {...model, version: model.version + 1, thinking_level: "none", pricing_ref: `price:${model.id}:2`} : model));
  const versionTwoKey = randomUUID();
  await call("POST", "/v1/chat/completions", chat(routes[0].id), {key: versionTwoKey});
  assert.equal(calls.length, 4);
  const versionedLedger = await ledger();
  const versionTwo = versionedLedger.find(row => row.request_id === versionTwoKey);
  assert.equal(Number(versionTwo.model_version), 2);
  assert.equal(Number(versionTwo.charged), 32);
  assert.deepEqual(versionTwo.usage, usage);
  for (const original of final)
    assert.deepEqual(versionedLedger.find(row => row.request_id === original.request_id), original);
  const versionedMoney = await financialState();
  // Replaying a v1 key under v2 must retain its first execution version.
  for (const replayKey of [key, versionTwoKey])
    await call("POST", "/v1/chat/completions", chat(routes[0].id), {key: replayKey});
  assert.equal(calls.length, 4);
  assert.deepEqual(await ledger(), versionedLedger);
  assert.deepEqual(await financialState(), versionedMoney);

  rejectDirection = "input";
  const deniedInput = randomUUID();
  await call("POST", "/v1/chat/completions", chat(routes[0].id), {
    key: deniedInput, status: 403, code: "inference_moderation_unconfirmed",
  });
  assert.equal(calls.length, 4);
  assert.deepEqual(await ledger(), versionedLedger);
  assert.deepEqual(await financialState(), versionedMoney);

  rejectDirection = "output";
  const deniedOutput = randomUUID();
  const response = await call("POST", "/v1/chat/completions", chat(routes[0].id), {
    key: deniedOutput, status: 403, code: "inference_moderation_unconfirmed",
  });
  assert.ok(!JSON.stringify(response).includes(routes[0].provider));
  assert.equal(calls.length, 5);

  rejectDirection = undefined;
  const approved = randomUUID();
  await call("POST", "/v1/chat/completions", chat(routes[0].id), {key: approved});
  const approvedLedger = await ledger();
  const approvedMoney = await financialState();
  await call("POST", "/v1/chat/completions", chat(routes[0].id), {key: approved});
  assert.equal(calls.length, 6);
  assert.deepEqual(await ledger(), approvedLedger);
  assert.deepEqual(await financialState(), approvedMoney);
  const execution = approvedLedger.find(row => row.request_id === approved);
  assert.equal(execution.status, "settled");
  assert.equal(Number(execution.charged), 32);
  for (const requestId of [deniedInput, deniedOutput, approved]) {
    const operations = checks.filter(row => row.request_id === requestId);
    assert.ok(operations.length > 0);
    for (const operation of operations) {
      assert.equal(operation.model_version, "2");
      assert.equal(operation.policy_ref, "test");
      if (operation.direction === "output")
        assert.equal(operation.expected_policy_version, "m12-ledger-1");
      assert.ok(audits.some(row => row.data_id === operation.operation_id));
    }
  }

});
