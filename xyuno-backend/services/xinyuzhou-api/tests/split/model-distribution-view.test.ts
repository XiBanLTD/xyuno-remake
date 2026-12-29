import { test } from "node:test";
import assert from "node:assert/strict";
import { ProductAdminOperations } from "../../src/business/product/operations-admin.js";
import type { AdminScope } from "../../src/business/ports/product-operations-admin.js";
import { adminReadOperation } from "../../src/api/product/admin-operation-routes.js";
import pg from "pg";
import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBusinessApi } from "../../src/runtime/application.js";
import { ProductService } from "../../src/runtime/product.js";
import { snapshotStore } from "../../src/data/model-sync.js";
import { synchronizeModels } from "../../src/business/model-sync.js";

test("price distribution is optional and superadmin only", async () => {
  const service = new ProductAdminOperations({} as never);
  let reads = 0;
  const scope = {
    requireBilling: async () => ({ prices: async () => ({ items: [] }) }),
    repository: { billingRoutes: async () => ({ rows: [] }) },
  } as unknown as AdminScope;
  const request = {
    actor: { id: "root", role: "superadmin" },
    path: "/prices",
    query: {},
    tenant: null,
    operation: adminReadOperation("/prices"),
  } as const;
  assert.deepEqual(await service.adminRead(scope, request), {
    items: [],
    routes: [],
  });
  scope.modelDistribution = async () => {
    reads++;
    return { state: "active", sequence: "1", models: [] };
  };
  assert.deepEqual((await service.adminRead(scope, request)).distribution, {
    state: "active",
    sequence: "1",
    models: [],
  });
  await assert.rejects(
    service.adminRead(scope, {
      ...request,
      actor: { id: "admin", role: "admin", tenant_id: "t" },
    }),
  );
  assert.equal(reads, 1);
  scope.modelDistribution = async () => ({ state: "unavailable" });
  assert.deepEqual((await service.adminRead(scope, request)).distribution, {
    state: "unavailable",
  });
});

test(
  "real product price transaction projects only the current leased Client target",
  { timeout: 30000 },
  async () => {
    const admin = new pg.Pool({ host: "127.0.0.1", database: "postgres" });
    const database = "distribution_view_" + randomUUID().replaceAll("-", "");
    const dir = mkdtempSync(join(tmpdir(), "distribution-view-"));
    const key = join(dir, "key");
    writeFileSync(key, "e".repeat(64), { mode: 0o600 });
    let app: any;
    let created = false;
    try {
      await admin.query("CREATE DATABASE " + database);
      created = true;
      app = createBusinessApi({
        postgres: { host: "127.0.0.1", database },
        schema: "view_test",
        upstream: "http://127.0.0.1:1",
        credentialFile: key,
        assetStorage: null,
        role: "migration",
      });
      await app.ready;
      const db = app.db,
        target = { tenant_id: "tenant", node_id: "node" };
      const billing = {
        schema: db.schema,
        prices: async () => ({ items: [{ model: "legacy" }] }),
      } as any;
      const product = new ProductService(db, {
        billing,
        background: false,
        modelTarget: target,
      });
      const legacy = new ProductService(db, { billing, background: false });
      const request = {
        actor: { id: "root", role: "superadmin" },
        method: "GET",
        path: "/admin/v1/product/prices",
      } as const;
      const read = () => product.adminHandle(request);
      const route = {
        id: "public",
        version: 2,
        display_name: "公开",
        provider_id: "private-provider",
        binding_digest: createHash("sha256").update(JSON.stringify(["private-provider", "vault/private"])).digest("hex"),
        upstream_model: "private-upstream",
        context_tokens: 4096,
        output_tokens: 100,
        thinking_levels: [],
        pricing_ref: "price:public:2",
        guardrail_policy_ref: "private-policy",
        permissions: [
          { configuration_ids: ["secret-app"], capabilities: ["text"] },
        ],
      };
      const publish = async (
        t: typeof target,
        sequence: string,
        models: (typeof route)[],
      ) => {
        const store = await snapshotStore(db.pool, db.schema, t),
          payload = JSON.stringify({ ...t, sequence, models }),
          event = {
            event_id: randomUUID(),
            sequence,
            digest: createHash("sha256").update(payload).digest("hex"),
            emergency: !models.length,
          };
        await synchronizeModels(
          t,
          {
            latest: async () => ({ event }),
            snapshot: async () => ({ payload }),
            acknowledge: async () => ({
              ok: true,
              lease_expires_at: new Date(Date.now() + 25000).toISOString(),
            }),
          },
          store,
        );
      };
      await publish({ ...target, tenant_id: "other" }, "8", [
        { ...route, id: "other-tenant" },
      ]);
      assert.deepEqual((await read()).distribution, { state: "unavailable" });
      await publish(target, "1", [route]);
      assert.deepEqual((await read()).distribution, {
        state: "active",
        sequence: "1",
        models: [{ id: "public", version: 2, display_name: "公开", pricing_ref: "price:public:2", guardrail_policy_ref: route.guardrail_policy_ref }],
      });
      // Only the price list itself carries the model signals. Q13/D3 用户 2026-12-28 授权: a deeper price path used to be the same read
      // without them; it now answers 404 like every other list read with extra path segments.
      assert.equal(Object.hasOwn(await read(), "model_signals"), true);
      await assert.rejects(product.adminHandle({ ...request, path: "/admin/v1/product/prices/anything" }), { status: 404, code: "not_found" });
      const old = await legacy.adminHandle(request);
      assert.equal(Object.hasOwn(old, "distribution"), false);
      assert.deepEqual(old.items, [{ model: "legacy" }]);
      assert.ok(Array.isArray(old.routes));
      for (const role of ["admin", "dealer"] as const)
        await assert.rejects(
          product.adminHandle({
            ...request,
            actor: { id: role, role, tenant_id: "tenant" },
          }),
        );
      await publish(target, "2", []);
      assert.deepEqual((await read()).distribution, {
        state: "active",
        sequence: "2",
        models: [],
      });
      await db.query(
        "UPDATE client_model_snapshots SET lease_expires_at=now()-interval '1 second' WHERE tenant_id=$1",
        [target.tenant_id],
      );
      assert.deepEqual((await read()).distribution, { state: "unavailable" });
    } finally {
      if (app) await app.close();
      if (created) await admin.query("DROP DATABASE " + database);
      await admin.end();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('price signals project only existing public models and preserve unavailable source', async () => {
  const service = new ProductAdminOperations({} as never);
  const scope = {
    requireBilling: async () => ({prices: async () => ({items:[]})}),
    repository: {billingRoutes:async () => ({rows:[{model:'public',channel:'text',enabled:false}]})},
    modelSignals: async () => new Map([['public',{model:'public',signal:'故障',total:101,failures:101,fault_count:99,timeout_count:1,rate_limited_count:1}]]),
  } as unknown as AdminScope;
  const request = {actor:{id:'root',role:'superadmin'},path:'/prices',query:{},tenant:null,operation:adminReadOperation('/prices')} as const;
  assert.deepEqual((await service.adminRead(scope, request)).model_signals, {public:{model:'public',signal:'故障',total:101,failures:101,fault_count:99,timeout_count:1,rate_limited_count:1}});
  scope.modelSignals = async () => null;
  assert.deepEqual((await service.adminRead(scope, request)).model_signals, {public:{signal:'暂无数据',total:null,failures:null,timeout_count:null,rate_limited_count:null,fault_count:null}});
  scope.modelSignals = async () => new Map();
  assert.deepEqual((await service.adminRead(scope, request)).model_signals, {public:{model:'public',signal:'普通',total:0,failures:0,timeout_count:0,rate_limited_count:0,fault_count:0}});
  await assert.rejects(service.adminRead(scope,{...request,actor:{id:'dealer',role:'dealer',tenant_id:'other'}}));
});
