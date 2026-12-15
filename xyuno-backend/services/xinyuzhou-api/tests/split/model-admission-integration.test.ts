import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../../src/data/database.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  ModelAdmission,
  type AdmissionSnapshot,
} from "../../src/business/inference/model-admission.js";
import { ModelRegistry } from "../../src/business/inference/models.js";
import { HttpProviderInference } from "../../src/business/inference/http-provider.js";
function fixture(enabled = true) {
  const route = {
    id: "public",
    provider_id: "p",
    upstream_model: "upstream",
    context_tokens: 4096,
    output_tokens: 200,
  };
  let snapshot: AdmissionSnapshot | null = {
    tenant_id: "tenant",
    models: [
      {
        ...route,
        permissions: [{ configuration_ids: ["app"], capabilities: ["text"] }],
      },
    ],
  };
  const account = { id: "account", tenant_id: "tenant" } as any;
  const registry = new ModelRegistry(
    {
      repository: {
        available: async () => ({ rows: [route] }),
        resolve: async () => ({ rows: [route] }),
      },
    } as any,
    {} as any,
    enabled ? new ModelAdmission(async () => snapshot) : undefined,
  );
  let writes = 0;
  const inference = new HttpProviderInference(
    {
      repository: {
        prepare: async () => {
          writes++;
          throw Error("unexpected reservation");
        },
      } as any,
    },
    registry,
    { json: async () => ({ configuration_id: "app", messages: [] }) } as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return {
    registry,
    inference,
    account,
    route,
    set: (s: AdmissionSnapshot | null) => (snapshot = s),
    get: () => snapshot!,
    writes: () => writes,
  };
}
test("registry public selection share live admission with inference budget", async () => {
  const f = fixture();
  assert.deepEqual(await f.registry.available(f.account, "app"), [f.route]);
  assert.equal(
    (await f.registry.resolve(f.account, "public", "app")).id,
    "public",
  );
  assert.equal(
    (
      await f.inference.budget(
        f.account,
        "app",
        AbortSignal.timeout(1000),
        "public",
      )
    ).budget,
    3896,
  );
  f.set({ ...f.get(), models: [] });
  assert.deepEqual(await f.registry.available(f.account, "app"), []);
  await assert.rejects(f.registry.resolve(f.account, "public", "app"), {
    code: "model_not_available",
  });
});
for (const state of [
  "withdrawn",
  "expired",
  "tenant",
  "configuration",
  "capability",
  "route",
  "split-grants",
])
  test(`HTTP inference ${state} blocks initial and retry before execution reservation`, async () => {
    const f = fixture();
    if (state === "expired") f.set(null);
    else if (state === "withdrawn") f.set({ ...f.get(), models: [] });
    else if (state === "tenant") f.set({ ...f.get(), tenant_id: "other" });
    else {
      const m = f.get().models[0];
      if (state === "configuration")
        m.permissions[0].configuration_ids = ["other"];
      if (state === "capability") m.permissions[0].capabilities = ["audio"];
      if (state === "route") m.upstream_model = "changed";
      if (state === "split-grants")
        m.permissions = [
          { configuration_ids: ["app"], capabilities: ["audio"] },
          { configuration_ids: ["other"], capabilities: ["text"] },
        ];
    }
    const requestId = randomUUID();
    for (let retry = 0; retry < 2; retry++)
      await assert.rejects(
        f.inference.generate(
          f.account,
          { model: "public", messages: [{ role: "user", content: "hello" }] },
          { requestId, configuration: "app" },
        ),
        { code: "model_not_available" },
      );
    assert.equal(f.writes(), 0);
  });
test("disabled admission preserves existing registry and budget behavior", async () => {
  const f = fixture(false);
  f.set(null);
  assert.equal((await f.registry.available(f.account, "app")).length, 1);
  assert.equal(
    (await f.registry.resolve(f.account, "public", "app")).id,
    "public",
  );
  assert.equal(
    (
      await f.inference.budget(
        f.account,
        "app",
        AbortSignal.timeout(1000),
        "public",
      )
    ).budget,
    3896,
  );
});

import { createServer } from "node:http";
import { admittedInference } from "../../src/runtime/model-admission.js";
import { HttpProviderTransport } from "../../src/infrastructure/inference/provider-transport.js";

test("runtime wrapper and HTTP provider: publish, withdraw, retry block and republish with counter ledger", async () => {
  let supplierCalls = 0;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    assert.equal(JSON.parse(raw).model, "upstream");
    supplierCalls++;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "reply",
        choices: [{ finish_reason: "stop", message: { content: "answer" } }],
        usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const account = { id: "a", tenant_id: "tenant" } as any;
    const route = {
      binding_digest: createHash("sha256").update(JSON.stringify(["p", "local-p"])).digest("hex"),
      id: "public",
      provider_id: "p",
      upstream_model: "upstream",
      base_url: `http://127.0.0.1:${(server.address() as any).port}`,
      credential: "test",
      context_tokens: 4096,
      output_tokens: 200,
      output_parameter: "max_tokens",
    };
    let snapshot: AdmissionSnapshot | null = {
      tenant_id: "tenant",
      models: [
        {
          ...route,
          permissions: [{ configuration_ids: ["app"], capabilities: ["text"] }],
        },
      ],
    };
    const published = snapshot;
    const admission = new ModelAdmission(async () => snapshot);
    const registry = new ModelRegistry(
      {
        repository: {
          resolve: async () => ({ rows: [route] }),
          available: async () => ({ rows: [route] }),
        },
      } as any,
      {} as any,
      admission,
    );
    // These are in-memory repository/reservation/ledger counters, not PostgreSQL billing.
    const rows = new Map<string, any>(),
      settled = new Set<string>();
    let prepares = 0,
      reservations = 0,
      charges = 0;
    const repository = {
      prepare: async (a: any[]) => {
        prepares++;
        if (!rows.has(a[1]))
          rows.set(a[1], {
            fingerprint: a[2],
            configuration_id: a[4],
            reservation: JSON.parse(a[5]),
            status: "prepared",
          });
      },
      execution: async (a: any[]) => ({ rows: [rows.get(a[1])] }),
      saveResponse: async (a: any[]) => {
        rows.get(a[1]).response = JSON.parse(a[2]);
      },
      complete: async (a: any[]) => {
        rows.get(a[1]).status = "completed";
      },
      fail: async () => {
        throw Error("unexpected failure");
      },
    };
    const gateway = {
      json: async (path: string, _account: any, opts: any) => {
        if (path.endsWith("execution-policy"))
          return { configuration_id: "app", messages: [] };
        if (path.endsWith("/reserve")) {
          reservations++;
          return { request: { status: "running" } };
        }
        if (path.endsWith("/finish")) {
          if (!settled.has(opts.requestId)) {
            settled.add(opts.requestId);
            charges++;
          }
          return { status: "completed" };
        }
        throw Error(path);
      },
    };
    const leases = {
      acquire: async () => "owner",
      submit: async () => {},
      release: async () => {},
      releaseCompleted: async () => {},
    };
    const source = new HttpProviderInference(
      { repository } as any,
      registry,
      gateway as any,
      { open: () => "test" } as any,
      new HttpProviderTransport(),
      leases,
    );
    const inference = admittedInference(source, admission, registry);
    const request = {
      model: "public",
      messages: [{ role: "user", content: "hello" }],
    };
    const requestId = randomUUID(),
      options = { requestId, configuration: "app" };
    assert.equal(
      (await inference.generate(account, request, options)).text,
      "answer",
    );
    assert.deepEqual(
      [supplierCalls, prepares, reservations, charges],
      [1, 1, 1, 1],
    );
    snapshot = { ...published, models: [] };
    for (const id of [requestId, randomUUID()])
      await assert.rejects(
        inference.generate(account, request, { ...options, requestId: id }),
        { code: "model_not_available" },
      );
    assert.deepEqual(
      [supplierCalls, prepares, reservations, charges],
      [1, 1, 1, 1],
    );
    snapshot = null;
    await assert.rejects(inference.generate(account, request, options), {
      code: "model_not_available",
    });
    snapshot = published;
    assert.equal(
      (await inference.generate(account, request, options)).text,
      "answer",
    );
    assert.deepEqual([supplierCalls, reservations, charges], [1, 1, 1]);
    assert.equal(
      (
        await inference.generate(account, request, {
          ...options,
          requestId: randomUUID(),
        })
      ).text,
      "answer",
    );
    assert.deepEqual([supplierCalls, reservations, charges], [2, 2, 2]);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((e) => (e ? reject(e) : resolve())),
    );
  }
});

import pg from "pg";
import { createHash } from "node:crypto";
import { snapshotStore } from "../../src/data/model-sync.js";
import { synchronizeModels } from "../../src/business/model-sync.js";
import { runtimeModelAdmission } from "../../src/runtime/model-admission.js";

test("PostgreSQL published snapshots fence runtime inference across node, lease expiry and withdrawal", async () => {
  const directory = mkdtempSync(join(tmpdir(), "admission-pg-bindings-"));
  const previousBindings = process.env.MODEL_PROVIDER_BINDINGS_FILE;
  process.env.MODEL_PROVIDER_BINDINGS_FILE = join(directory, "bindings.json");
  writeFileSync(process.env.MODEL_PROVIDER_BINDINGS_FILE, JSON.stringify([{
    provider_id: "p", credential_ref: "local-p", provider_revision: 1, base_url: "http://127.0.0.1:1/v1",
  }]));
  const pool = new pg.Pool({ host: "127.0.0.1", database: "postgres" });
  const schema = "admission_" + randomUUID().replaceAll("-", "");
  const target = { tenant_id: "tenant", node_id: "node-a" };
  try {
    await pool.query("CREATE SCHEMA " + schema);
    const store = await snapshotStore(pool, schema, target);
    await pool.query("CREATE TABLE " + schema + ".model_providers (id text, revision integer, base_url text, credential text, enabled boolean, name text, concurrency_limit integer, created_at timestamptz, updated_at timestamptz)");
    await pool.query("CREATE TABLE " + schema + ".provider_leases (provider_id text, expires_at timestamptz)");
    await pool.query("INSERT INTO " + schema + ".model_providers (id,revision,base_url,credential,enabled) VALUES ('p',1,'http://127.0.0.1:1/v1','local-ciphertext',true)");
    const route = {
      binding_digest: createHash("sha256").update(JSON.stringify(["p", "local-p"])).digest("hex"),
      id: "public",
      provider_id: "p",
      upstream_model: "upstream",
      display_name: "Public",
      version: 1,
      context_tokens: 4096,
      output_tokens: 200,
      thinking_levels: [],
      pricing_ref: "p",
      guardrail_policy_ref: "g",
      permissions: [{ configuration_ids: ["app"], capabilities: ["text"] }],
    };
    let sequence = "1",
      models = [route];
    const payload = () => JSON.stringify({ ...target, sequence, models });
    const sync = () =>
      synchronizeModels(
        target,
        {
          latest: async () => ({
            event: {
              event_id: randomUUID(),
              sequence,
              emergency: models.length === 0,
              digest: createHash("sha256").update(payload()).digest("hex"),
            },
          }),
          snapshot: async () => ({ payload: payload() }),
          acknowledge: async () => ({
            ok: true,
            lease_expires_at: new Date(Date.now() + 20000).toISOString(),
          }),
        },
        store,
      );
    const db = new Database({ host: "127.0.0.1", database: "postgres" }, schema);
    const credential = { open: (value: string) => { assert.equal(value, "local-ciphertext"); return "fixture-key"; } } as any;
    const admission = runtimeModelAdmission(db, target, credential);
    const registry = new ModelRegistry(
      {
        repository: {
          resolve: async () => ({ rows: [{ ...route, provider_revision: 1, base_url: "http://127.0.0.1:1/v1" }] }),
          available: async () => ({ rows: [{ ...route, provider_revision: 1, base_url: "http://127.0.0.1:1/v1" }] }),
        },
      } as any,
      {} as any,
      admission,
    );
    // This source counter verifies runtime execution entry, not a supplier or ledger.
    let executions = 0;
    const source = {
      generate: async () => {
        executions++;
        return { text: "ok" };
      },
      budget: async () => ({}),
      cancel: async () => {},
    };
    const inference = admittedInference(source, admission, registry);
    const account = { id: "a", tenant_id: "tenant" } as any;
    const invoke = () =>
      inference.generate(
        account,
        { model: "public" },
        { configuration: "app" },
      );
    await assert.rejects(invoke(), { code: "model_not_available" });
    await sync();
    await invoke();
    await invoke();
    assert.equal(executions, 2);
    const other = runtimeModelAdmission(db, { ...target, node_id: "node-b" }, credential);
    await assert.rejects(other.assert(account, route, "app"), {
      code: "model_not_available",
    });
    await pool.query(
      "UPDATE " +
        schema +
        ".client_model_snapshots SET lease_expires_at=now()-interval '1 second'",
    );
    await assert.rejects(invoke(), { code: "model_not_available" });
    assert.equal(executions, 2);
    await sync();
    await invoke();
    assert.equal(executions, 3);
    sequence = "2";
    models = [];
    await sync();
    await assert.rejects(invoke(), { code: "model_not_available" });
    assert.equal(executions, 3);
    sequence = "3";
    models = [route];
    await sync();
    await invoke();
    assert.equal(executions, 4);
    await db.pool.end();
  } finally {
    await pool.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    await pool.end();
    if (previousBindings === undefined) delete process.env.MODEL_PROVIDER_BINDINGS_FILE;
    else process.env.MODEL_PROVIDER_BINDINGS_FILE = previousBindings;
    rmSync(directory, { recursive: true, force: true });
  }
});
