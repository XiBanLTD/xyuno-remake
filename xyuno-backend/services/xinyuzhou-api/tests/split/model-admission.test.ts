import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ModelAdmission,
  type AdmissionSnapshot,
} from "../../src/business/inference/model-admission.js";
import type { InferenceAccount } from "../../src/business/ports/inference.js";
import { ApplicationService } from "../../src/business/application/service.js";
import type {
  ApplicationPorts,
  ApplicationAccount,
} from "../../src/business/ports/application.js";
import { ModelRegistry } from "../../src/business/inference/models.js";
import type { ModelsUnit } from "../../src/business/ports/inference-repositories.js";
import { HttpProviderInference } from "../../src/business/inference/http-provider.js";
import { randomUUID } from "node:crypto";

test("admission requires live tenant, route and a single complete grant", async () => {
  const route = {
    id: "demo",
    provider_id: "provider",
    upstream_model: "upstream",
  };
  const account = { tenant_id: "tenant" } as InferenceAccount;
  let snapshot: AdmissionSnapshot | null = {
    tenant_id: "tenant",
    models: [
      {
        ...route,
        permissions: [
          { configuration_ids: ["app"], capabilities: ["text"] },
          { configuration_ids: ["other"], capabilities: ["audio_input"] },
        ],
      },
    ],
  };
  const gate = new ModelAdmission(async () => snapshot);
  assert.equal(await gate.allows(account, route, "app"), true);
  assert.equal(
    await gate.allows(account, route, "app", ["text", "audio_input"]),
    false,
  );
  assert.equal(
    await gate.allows({ ...account, tenant_id: "other" }, route, "app"),
    false,
  );
  assert.equal(
    await gate.allows(account, { ...route, provider_id: "other" }, "app"),
    false,
  );
  assert.equal(
    await gate.allows(account, { ...route, upstream_model: "other" }, "app"),
    false,
  );
  snapshot.models[0].permissions = [
    { configuration_ids: [], capabilities: ["text"] },
  ];
  assert.equal(await gate.allows(account, route, "any-app"), true);
  snapshot = null;
  await assert.rejects(gate.assert(account, route, "app"), {
    code: "model_not_available",
  });
});

test("both application lists and price lookup exclude revoked gateway model", async () => {
  let admitted = true;
  let priced: string[] = [];
  let priceEnabled = true, priceRevision = 1;
  const ports = {
    policy: async () => ({ configuration_id: "app" }),
    admittedModels: async () =>
      admitted
        ? [
            {
              id: "qwen3.7-plus",
              created_at: new Date(0),
              context_tokens: 12000,
              output_tokens: 0,
              provider: "lingxin",
              pricing_ref: "price:qwen3.7-plus:1",
              audio_input: false,
              audio_output: false,
            },
          ]
        : [],
    upstreamCapabilities: async () => {
      assert.equal(admitted, true);
      return { audio_input: true, audio_output: true };
    },
    repository: {
      prices: async (models: string[]) => {
        priced = models;
        return [{model:"qwen3.7-plus",mode:"free",enabled:priceEnabled,revision:priceRevision}];
      },
    },
  } as unknown as ApplicationPorts;
  const service = new ApplicationService(ports);
  const account = { grants: ["chat:text", "chat:voice"] } as ApplicationAccount;
  assert.equal((await service.standardModels(account, "app")).data.length, 1);
  const visible = await service.models(account, "app");
  assert.equal(visible.items[0].audio, false);
  assert.deepEqual(priced, ["qwen3.7-plus"]);
  priceEnabled = false;
  assert.deepEqual((await service.models(account, "app")).items, []);
  priceEnabled = true; priceRevision = 2;
  assert.deepEqual((await service.standardModels(account, "app")).data, []);
  admitted = false;
  assert.deepEqual((await service.standardModels(account, "app")).data, []);
  assert.deepEqual((await service.models(account, "app")).items, []);
  assert.deepEqual(priced, []);
});

test("registry lists read one snapshot for all routes including gateway", async () => {
  let reads = 0;
  const route = {
    id: "demo",
    provider_id: "provider",
    upstream_model: "upstream",
  };
  const gate = new ModelAdmission(async () => {
    reads++;
    return {
      tenant_id: "tenant",
      models: [
        {
          ...route,
          permissions: [{ configuration_ids: [], capabilities: ["text"] }],
        },
      ],
    };
  });
  const unit = {
    repository: {
      available: async () => ({ rows: [route, { ...route, id: "other" }] }),
    },
  } as unknown as ModelsUnit;
  const registry = new ModelRegistry(unit, {} as never, gate);
  const account = { tenant_id: "tenant" } as InferenceAccount;
  assert.deepEqual(
    (await registry.available(account, "app")).map((row) => row.id),
    ["demo"],
  );
  assert.equal(reads, 1);
  assert.deepEqual(
    (await registry.admittedAvailable(account, "app")).map((row) => row.id),
    ["demo"],
  );
  assert.equal(reads, 2);
});

test("public aliases sharing an upstream require separate grants and revocation", async () => {
  const route = { id: "primary", provider_id: "p", upstream_model: "shared" };
  let models = [
    {
      ...route,
      permissions: [{ configuration_ids: [], capabilities: ["text"] }],
    },
  ];
  const gate = new ModelAdmission(async () => ({
    tenant_id: "tenant",
    models,
  }));
  const account = { tenant_id: "tenant" } as InferenceAccount;
  const alias = { ...route, id: "alias" };
  assert.equal(await gate.allows(account, route, "app"), true);
  assert.equal(await gate.allows(account, alias, "app"), false);
  models.push({
    ...alias,
    permissions: [{ configuration_ids: [], capabilities: ["text"] }],
  });
  assert.equal(await gate.allows(account, alias, "app"), true);
  assert.equal(
    await gate.allows(account, { ...alias, upstream_model: "wrong" }, "app"),
    false,
  );
  models = models.filter((model) => model.id !== "primary");
  assert.equal(await gate.allows(account, route, "app"), false);
  assert.equal(await gate.allows(account, alias, "app"), true);
});

test("withdrawal while acquiring a lease rejects before reservation and releases lease", async () => {
  const route = {
    id: "public",
    provider_id: "p",
    upstream_model: "upstream",
    context_tokens: 4096,
    output_tokens: 200,
  };
  let active = true,
    reservations = 0,
    releases = 0;
  const gate = new ModelAdmission(async () => ({
    tenant_id: "tenant",
    models: active
      ? [
          {
            ...route,
            permissions: [
              { configuration_ids: ["app"], capabilities: ["text"] },
            ],
          },
        ]
      : [],
  }));
  const registry = new ModelRegistry(
    {
      repository: { resolve: async () => ({ rows: [route] }) },
    } as unknown as ModelsUnit,
    {} as never,
    gate,
  );
  let saved: unknown;
  const repository = {
    prepare: async (args: unknown[]) => {
      saved = {
        fingerprint: args[2],
        configuration_id: args[4],
        status: "prepared",
      };
    },
    execution: async () => ({ rows: [saved] }),
  };
  const gateway = {
    json: async (path: string) => {
      if (path.endsWith("execution-policy"))
        return { configuration_id: "app", messages: [] };
      reservations++;
      throw Error("unexpected reservation");
    },
  };
  const leases = {
    acquire: async () => {
      active = false;
      return "owner";
    },
    release: async () => {
      releases++;
    },
  };
  const provider = new HttpProviderInference(
    { repository } as never,
    registry,
    gateway as never,
    {} as never,
    {} as never,
    leases as never,
  );
  await assert.rejects(
    provider.generate(
      { id: "account", tenant_id: "tenant" } as InferenceAccount,
      { model: "public", messages: [{ role: "user", content: "hello" }] },
      { requestId: randomUUID(), configuration: "app" },
    ),
    { code: "model_not_available" },
  );
  assert.equal(reservations, 0);
  assert.equal(releases, 1);
});

test('submission rejects a snapshot version or thinking selection changed after resolution', async () => {
  const route = {id:'alias',provider_id:'p',upstream_model:'qwen4-max'};
  let model = {...route,version:1,thinking_level:'high',thinking_levels:['none','high'],permissions:[{configuration_ids:[],capabilities:['text']}]};
  const admission = new ModelAdmission(async()=>({tenant_id:'tenant',models:[model]}));
  const registry = new ModelRegistry({repository:{resolve:async()=>({rows:[route]})}} as unknown as ModelsUnit, {} as never, admission);
  const account = {id:'a',tenant_id:'tenant'};
  const resolved = await registry.resolve(account,'alias','app');
  await registry.assertAdmission(account,resolved,'app');
  model={...model,version:2};
  await assert.rejects(()=>registry.assertAdmission(account,resolved,'app'),{code:'model_not_available'});
  model={...model,version:1,thinking_level:'none'};
  await assert.rejects(()=>registry.assertAdmission(account,resolved,'app'),{code:'model_not_available'});
  const current = await registry.resolve(account,'alias','app');
  assert.equal(current.thinking_level,'none');
  await registry.assertAdmission(account,current,'app');
});
