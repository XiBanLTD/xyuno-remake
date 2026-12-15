import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createModelNodeGrantValidator,
  ModelDelivery,
} from "../src/business/model-delivery.js";
const node = { tenant_id: "tenant-a", node_id: "node" };
const request = {
  ...node,
  model_id: "model",
  configuration_ids: ["config"],
  capabilities: ["chat"],
};
const token = "controlled-test-token-00000000000000000";
const entry = {
  ...node,
  model_grants: [
    { model_id: "model", configuration_ids: [], capabilities: ["chat"] },
  ],
  token_sha256: createHash("sha256").update(token).digest("hex"),
};
test("grant checks use exact tenant and node pairs and reload each operation", async () => {
  let nodes: unknown = [entry];
  let reads = 0;
  const validate = createModelNodeGrantValidator(async () => {
    reads++;
    return nodes;
  });
  await validate([request]);
  await assert.rejects(
    validate([{ ...request, tenant_id: "tenant-b" }]),
    /未注册/,
  );
  await assert.rejects(
    validate([{ ...request, node_id: "unknown" }]),
    /未注册/,
  );
  nodes = [];
  await assert.rejects(validate([request]), /未注册/);
  assert.equal(reads, 4);
});
test("registry rejects missing, malformed, duplicate identities and duplicate hashes without leaking contents", async () => {
  for (const nodes of [
    undefined,
    {},
    [null],
    [{ ...entry, token_sha256: "bad" }],
    [entry, { ...entry, token_sha256: "b".repeat(64) }],
    [entry, { ...entry, node_id: "other" }],
  ]) {
    await assert.rejects(
      createModelNodeGrantValidator(async () => nodes)([request]),
      { message: "节点授权配置不可用。" },
    );
  }
  await assert.rejects(
    createModelNodeGrantValidator(async () => {
      throw Error(token);
    })([request]),
    { message: "节点授权配置不可用。" },
  );
});
test("delivery authentication shares registry validation and exposes only identity", async () => {
  const delivery = new ModelDelivery({} as any, async () => [entry]);
  assert.deepEqual(await delivery.authenticate(`Bearer ${token}`), node);
  const invalid = new ModelDelivery({} as any, async () => [
    entry,
    { ...entry, token_sha256: "b".repeat(64) },
  ]);
  await assert.rejects(invalid.authenticate(`Bearer ${token}`), {
    message: "节点授权配置不可用。",
  });
});

test("independent grants cover each configuration without combining capabilities", async () => {
  const check = (model_grants: unknown, r = request) =>
    createModelNodeGrantValidator(async () => [{ ...entry, model_grants }])([
      r,
    ]);
  await assert.rejects(check(undefined), /权限/);
  for (const malformed of [
    null,
    {},
    [{}],
    [{ model_id: "model", configuration_ids: [], capabilities: "chat" }],
  ])
    await assert.rejects(check(malformed), /配置不可用/);
  await assert.rejects(
    check(
      [
        {
          model_id: "model",
          configuration_ids: ["config"],
          capabilities: ["chat"],
        },
        {
          model_id: "model",
          configuration_ids: ["config"],
          capabilities: ["image"],
        },
      ],
      { ...request, capabilities: ["chat", "image"] },
    ),
    /权限/,
  );
  await check(
    [
      {
        model_id: "model",
        configuration_ids: ["config"],
        capabilities: ["chat"],
      },
      {
        model_id: "model",
        configuration_ids: ["other"],
        capabilities: ["chat"],
      },
    ],
    { ...request, configuration_ids: ["config", "other"] },
  );
  await assert.rejects(
    check(
      [
        {
          model_id: "model",
          configuration_ids: ["config"],
          capabilities: ["chat"],
        },
      ],
      { ...request, configuration_ids: [] },
    ),
    /权限/,
  );
  await check(entry.model_grants, { ...request, configuration_ids: [] });
});

test("registry rejects ambiguous grant restrictions and malformed arrays", async () => {
  const grant = entry.model_grants[0]!;
  for (const value of [
    { ...grant, configuration_id: "restricted" },
    { ...grant, capabilities: [] },
    { ...grant, configuration_ids: ["config", "config"] },
    { ...grant, capabilities: ["chat", "chat"] },
    { ...grant, configuration_ids: [null] },
    { ...grant, capabilities: [""] },
  ])
    await assert.rejects(
      createModelNodeGrantValidator(async () => [
        { ...entry, model_grants: [value] },
      ])([request]),
      { message: "节点授权配置不可用。" },
    );
  await createModelNodeGrantValidator(async () => [
    { ...entry, metadata: "compatible" },
  ])([request]);
});
test("payload identity is checked even for empty revocations", async () => {
  const id = "11111111-1111-1111-1111-111111111111";
  let target = node;
  let writes = 0;
  const delivery = new ModelDelivery(
    {
      snapshot: async () => JSON.stringify({ ...target, models: [] }),
      acknowledge: async () => {
        writes++;
        return "lease";
      },
    } as unknown as ConstructorParameters<typeof ModelDelivery>[0],
    async () => [{ ...entry, model_grants: [] }],
  );
  await delivery.snapshot(node, id);
  target = { ...node, tenant_id: "other" };
  await assert.rejects(delivery.snapshot(node, id), /快照不存在/);
  await assert.rejects(
    delivery.acknowledge(node, {
      event_id: id,
      sequence: "1",
      digest: "a".repeat(64),
    }),
    /回执与当前目标/,
  );
  assert.equal(writes, 0);
});
