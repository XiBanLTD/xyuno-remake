import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { PgModelCatalogStore } from "../src/data/model-catalog.js";
import { createModelNodeGrantValidator } from "../src/business/model-delivery.js";
import { ModelCatalogService } from "../src/business/model-catalog.js";
test("Platform catalog persistence, revisions, immutable versions and scope rollback", async () => {
  const admin = new pg.Pool({ host: "127.0.0.1", database: "postgres" });
  const database = "model_catalog_test_" + Date.now();
  await admin.query(`CREATE DATABASE ${database}`);
  const pool = new pg.Pool({ host: "127.0.0.1", database });
  try {
    const store = new PgModelCatalogStore(pool);
    await store.initialize();
    const service = new ModelCatalogService(store, createModelNodeGrantValidator(async () => ["a", "b"].map(tenant_id => ({tenant_id, node_id:"node-a", token_sha256:tenant_id.repeat(64), model_grants:["qwen","first","second"].map(model_id => ({model_id,configuration_ids:[],capabilities:["text"]}))}))), async () => ({pricing_mode:"tokens",guardrail_mode:"observe"}));
    const actor = { id: "test", name: "test", role: "superadmin" as const };
    const model = {
      id: "qwen",
      display_name: "模型",
      provider_id: "provider",
      upstream_model: "qwen4-max",
      credential_ref: "vault/provider",
      provider_enabled: true,
      context_tokens: 4096,
      output_tokens: 500,
      capabilities: ["text"],
      thinking_levels: ["low"],
      scopes: [
        {
          tenant_id: "a",
          configuration_ids: [],
          node_ids: ["node-a"],
          capabilities: ["text"],
        },
      ],
      pricing_ref: "price-v1",
      guardrail_policy_ref: "guard-v1",
    };
    const write = (op: string, body: unknown) =>
      service.handle(actor, "POST", ["qwen", op], op === "draft" ? { reason: "synthetic draft change", ...(body as object) } : body);
    await assert.rejects(service.handle(actor, "POST", ["qwen", "draft"], { revision: 0, model }), /有效标识/);
    await assert.rejects(write("draft", {revision: 0, model: {...model, credential_ref: "sk-synthetic-plaintext-secret"}}), /不能直接填写密钥/);
    assert.equal((await pool.query("SELECT * FROM platform_model_draft_audit")).rowCount, 0);
    await write("draft", { revision: 0, model });
    await assert.rejects(
      write("publications", { revision: 1, action: "publish", reason: "test" }),
      new RegExp("供应商"),
    );
    await service.handle(actor, "POST", ["providers", "provider", "changes"], {
      revision: 0, display_name: "Provider", credential_ref: "vault/provider",
      enabled: true, reason: "register", affected_models: [],
    });
    await assert.rejects(write("publications", {revision:1, action:["disable"],reason:"bad"}), /发布动作/);
    const races = await Promise.allSettled([
      write("draft", {
        revision: 1,
        model: { ...model, provider_enabled: true },
      }),
      write("draft", {
        revision: 1,
        model: { ...model, provider_enabled: true },
      }),
    ]);
    assert.equal(races.filter((r) => r.status === "fulfilled").length, 1);
    const draftHistory = (await store.read("qwen"))!.draft_history;
    assert.deepEqual(draftHistory.map(entry => entry.revision), [2, 1]);
    for (const entry of draftHistory) {
      assert.equal(entry.actor_id, actor.id);
      assert.equal(entry.reason, "synthetic draft change");
      assert.ok(Number.isFinite(Date.parse(entry.created_at)));
      assert.equal("model" in entry, false);
    }
    assert.equal((await pool.query("SELECT * FROM platform_model_draft_audit WHERE id=$1", ["qwen"])).rowCount, 2);
    await write("publications", {
      revision: 2,
      action: "publish",
      reason: "test",
    });
    const published = await service.handle(actor, "GET", ["qwen"], undefined) as Awaited<ReturnType<PgModelCatalogStore["read"]>>;
    assert.deepEqual(published!.versions[0]!.verification, {pricing_mode:"tokens",guardrail_mode:"observe"});
    assert.equal(published!.versions[0]!.model.pricing_ref, "price-v1");
    assert.equal(published!.versions[0]!.model.guardrail_policy_ref, "guard-v1");
    assert.equal("verification" in published!.versions[0]!.model, false);
    await write("publications", {
      revision: 3,
      action: "disable",
      reason: "stop",
    });
    await write("rollback", {
      revision: 4,
      target_version: 1,
      reason: "restore",
    });
    assert.equal(
      (await new PgModelCatalogStore(pool).read("qwen"))?.item
        .published_version,
      3,
    );
    assert.deepEqual(
      (await store.read("qwen"))?.versions.map((v) => v.action),
      ["publish", "disable", "publish"],
    );
    await write("draft", {
      revision: 5,
      model: { ...model, provider_enabled: true, scopes: [] },
    });
    await assert.rejects(
      write("rollback", { revision: 6, target_version: 1, reason: "revoked" }),
      new RegExp("历史授权"),
    );
    await assert.rejects(
      service.handle({ ...actor, role: "dealer" }, "GET", [], undefined),
      new RegExp("超级管理员"),
    );
    await assert.rejects(
      write("draft", { revision: 6, model: { ...model, api_key: "secret" } }),
      new RegExp("不支持"),
    );
    assert.ok(!JSON.stringify(await store.read("qwen")).includes("secret"));
    const events = async () => (await pool.query(
      "SELECT * FROM platform_model_outbox ORDER BY sequence, tenant_id, node_id"
    )).rows;
    const initial = await events();
    assert.equal(initial.length, 3);
    assert.deepEqual(initial.map(e => JSON.parse(e.payload).models.length), [1, 0, 1]);
    for (const e of initial) {
      assert.equal(createHash("sha256").update(e.payload).digest("hex"), e.digest);
      for (const distributed of JSON.parse(e.payload).models) {
        assert.equal(distributed.binding_digest, createHash("sha256").update(JSON.stringify([distributed.provider_id, model.credential_ref])).digest("hex"));
      }
      assert.doesNotMatch(e.payload, /credential_ref|vault|actor_id|reason|node_ids/);
    }
    const move = { ...model, provider_enabled: true, scopes: [
      { ...model.scopes[0], tenant_id: "b", configuration_ids: ["new-config"] },
    ] };
    await write("draft", { revision: 6, model: move });
    await write("publications", { revision: 7, action: "publish", reason: "move" });
    const [revoked, granted] = (await events()).slice(-2);
    assert.equal(revoked.tenant_id, "a");
    assert.deepEqual(JSON.parse(revoked.payload).models, []);
    assert.equal(granted.tenant_id, "b");
    assert.equal(granted.sequence, revoked.sequence);
    assert.deepEqual(JSON.parse(granted.payload).models[0].permissions,
      [{configuration_ids: ["new-config"], capabilities: ["text"]}]);
    await pool.query("ALTER TABLE platform_model_outbox ADD CONSTRAINT fail_delivery CHECK (NOT emergency)");
    const stop = () => write("publications", { revision: 8, action: "emergency_disable", reason: "stop" });
    await assert.rejects(stop(), /fail_delivery/);
    assert.equal((await store.read("qwen"))?.item.revision, 8);
    assert.equal((await store.read("qwen"))?.versions.length, 4);
    assert.equal((await events()).length, 5);
    await pool.query("ALTER TABLE platform_model_outbox DROP CONSTRAINT fail_delivery");
    await stop();
    const stopped = (await events()).at(-1);
    assert.equal(stopped.emergency, true);
    assert.deepEqual(JSON.parse(stopped.payload).models, []);

    const publish = async (id: string) => {
      await service.handle(actor, "POST", [id, "draft"], {revision: 0, reason: "synthetic draft", model: {...move, id}});
      await service.handle(actor, "POST", [id, "publications"],
        {revision: 1, action: "publish", reason: "concurrent"});
    };
    await Promise.all([publish("first"), publish("second")]);
    const latest = (await events()).at(-1);
    assert.deepEqual(JSON.parse(latest.payload).models.map((m: {id: string}) => m.id),
      ["first", "second"]);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${database}`);
    await admin.end();
  }
});
