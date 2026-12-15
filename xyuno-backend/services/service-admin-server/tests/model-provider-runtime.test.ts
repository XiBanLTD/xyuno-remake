import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import pg from "pg";
import { createManagementServer } from "../src/runtime/server.js";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PgModelCatalogStore } from "../src/data/model-catalog.js";

test("real runtime provider routes use root and database credentials over loopback HTTP", async () => {
  const admin = new pg.Pool({ host: "127.0.0.1", database: "postgres" });
  const database = "provider_test_" + randomBytes(8).toString("hex");
  await admin.query("CREATE DATABASE " + database);
  const pool = new pg.Pool({ host: "127.0.0.1", database });
  const dir = mkdtempSync(join(tmpdir(), "provider-runtime-"));
  const registry = join(dir, "nodes.json"),
    previous = process.env.MODEL_SYNC_NODES_FILE;
  writeFileSync(
    registry,
    JSON.stringify([
      { tenant_id: "t", node_id: "n", token_sha256: "a".repeat(64), model_grants: ["a","b","c","d"].map(model_id => ({model_id,configuration_ids:[],capabilities:["text"]})) },
    ]),
  );
  process.env.MODEL_SYNC_NODES_FILE = registry;
  const authority = http.createServer((req, res) => {
    const price = req.url!.includes('model-prices');
    assert.equal(req.headers.authorization, price ? 'Bearer price-test' : 'Bearer policy-test');
    const id = decodeURIComponent(new URL(req.url!, 'http://localhost').pathname.split('/').pop()!);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({code:'ok',data:price ? {model:id,pricing_ref:`price:${id}:1`,revision:1,mode:'free',enabled:true,unit_price:0,input_price:0,output_price:0,max_charge:0} : {ref:id,exists:true,mode:'enforce'}}));
  });
  await new Promise<void>(resolve => authority.listen(0, '127.0.0.1', resolve));
  const authorityEnv = {MODEL_PRICE_AUTHORITY_URL:`http://127.0.0.1:${(authority.address() as any).port}`,MODEL_PRICE_AUTHORITY_TOKEN:'price-test',MODEL_GUARDRAIL_AUTHORITY_URL:`http://127.0.0.1:${(authority.address() as any).port}`,MODEL_GUARDRAIL_AUTHORITY_TOKEN:'policy-test'};
  const previousAuthority = Object.fromEntries(Object.keys(authorityEnv).map(key => [key,process.env[key]]));
  Object.assign(process.env,authorityEnv);
  let runtime: ReturnType<typeof createManagementServer> | undefined;
  let server: ReturnType<typeof createManagementServer>["server"];
  let disabled: ReturnType<typeof createManagementServer> | undefined;
  try {
    const store = new PgModelCatalogStore(pool);
    await store.initialize();
    await pool.query(`CREATE SCHEMA platform;
  CREATE TABLE platform.accounts(id text primary key,name text,role text,disabled bigint);
  CREATE TABLE platform.access_keys(id text primary key,account_id text,digest text,revoked bigint,expires_at bigint);
  INSERT INTO platform.accounts VALUES('staff','Synthetic staff','dealer',0)`);
    const root = "synthetic-root",
      staff = "mk-" + "s".repeat(40);
    await pool.query(
      "INSERT INTO platform.access_keys VALUES($1,$1,$2,0,4102444800)",
      ["staff", createHash("sha256").update(staff).digest("hex")],
    );
    runtime = createManagementServer({
      postgres: { host: "127.0.0.1", database },
      rootToken: root,
      secrets: [],
      modelCatalog: true,
      bootstrap: {
        settings: {},
        voices: [],
        clientUrl: "",
        promptVariable: "",
        configuredSnCount: 0,
      },
    });
    await runtime.ready;
    server = runtime.server;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + (server.address() as any).port;
    const call = async (path: string, body?: unknown, role = "superadmin") => {
      const r = await fetch(origin + "/api/model-catalog/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          authorization: "Bearer " + (role === "superadmin" ? root : staff),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json() };
    };
    const ok = async (path: string, body?: unknown) => {
      const r = await call(path, body);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body as any;
    };
    const provider = (
      revision: number,
      enabled: boolean,
      affected_models: unknown[] = [],
    ) => ({
      revision,
      display_name: "Synthetic provider",
      credential_ref: "vault/p",
      enabled,
      reason: "synthetic change",
      affected_models,
    });
    const model = (id: string, provider_id = "p") => ({
      id,
      display_name: id,
      provider_id,
      upstream_model: id,
      credential_ref: "vault/p",
      provider_enabled: true,
      context_tokens: 4096,
      output_tokens: 256,
      capabilities: ["text"],
      thinking_levels: [],
      scopes: [
        {
          tenant_id: "t",
          node_ids: ["n"],
          configuration_ids: [],
          capabilities: ["text"],
        },
      ],
      pricing_ref: `price:${id}:1`,
      guardrail_policy_ref: "guard",
    });
    assert.equal(
      (await call("providers/list", undefined, "dealer")).status,
      403,
    );
    assert.equal(
      (await call("providers/p/changes", provider(0, true), "dealer")).status,
      403,
    );
    assert.equal(
      (
        await call(
          "a/publications",
          { revision: 1, action: "publish", reason: "denied" },
          "dealer",
        )
      ).status,
      403,
    );
    await ok("providers/p/changes", provider(0, true));
    await ok("a/draft", {
      revision: 0,
      reason: "runtime draft",
      model: model("a"),
    });
    writeFileSync(
      registry,
      JSON.stringify([
        { tenant_id: "other", node_id: "n", token_sha256: "a".repeat(64), model_grants: ["a","b","c","d"].map(model_id => ({model_id,configuration_ids:[],capabilities:["text"]})) },
      ]),
    );
    assert.notEqual(
      (
        await call("a/publications", {
          revision: 1,
          action: "publish",
          reason: "wrong tenant",
        })
      ).status,
      200,
    );
    writeFileSync(registry, "[]");
    assert.notEqual(
      (
        await call("a/publications", {
          revision: 1,
          action: "publish",
          reason: "revoked",
        })
      ).status,
      200,
    );
    writeFileSync(
      registry,
      JSON.stringify([
        { tenant_id: "t", node_id: "n", token_sha256: "a".repeat(64), model_grants: ["a","b","c","d"].map(model_id => ({model_id,configuration_ids:[],capabilities:["text"]})) },
      ]),
    );
    await ok("a/publications", {
      revision: 1,
      action: "publish",
      reason: "publish",
    });
    assert.equal((await store.read("a"))!.item.status, "published");
    await ok(
      "providers/p/changes",
      provider(1, false, [{ id: "a", version: 1 }]),
    );
    assert.equal((await store.read("a"))!.item.status, "disabled");
    assert.notEqual(
      (
        await call("a/rollback", {
          revision: 3,
          target_version: 1,
          reason: "disabled provider",
        })
      ).status,
      200,
    );
    disabled = createManagementServer({
      postgres: { host: "127.0.0.1", database },
      rootToken: root,
      secrets: [],
      modelCatalog: false,
      bootstrap: {
        settings: {},
        voices: [],
        clientUrl: "",
        promptVariable: "",
        configuredSnCount: 0,
      },
    });
    await disabled.ready;
    disabled.server.listen(0, "127.0.0.1");
    await once(disabled.server, "listening");
    const address = disabled.server.address();
    assert(address && typeof address === "object");
    for (const [path, body] of [
      ["providers/list", undefined],
      ["providers/p/changes", provider(0, true)],
      ["a/publications", { revision: 3, action: "publish", reason: "closed" }],
    ] as const) {
      const response: Response = await fetch(
        "http://127.0.0.1:" + address.port + "/api/model-catalog/" + path,
        {
          method: body ? "POST" : "GET",
          headers: {
            authorization: "Bearer " + root,
            "content-type": "application/json",
          },
          body: body ? JSON.stringify(body) : undefined,
        },
      );
      assert.equal(response.status, 503);
      await response.arrayBuffer();
    }
  } finally {
    await new Promise<void>(resolve => authority.close(() => resolve()));
    for(const [key,value] of Object.entries(previousAuthority)) { if(value === undefined) delete process.env[key]; else process.env[key]=value; }
    await disabled?.close();
    await runtime?.close();
    if (previous === undefined) delete process.env.MODEL_SYNC_NODES_FILE;
    else process.env.MODEL_SYNC_NODES_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
    await pool.end();
    await admin.query("DROP DATABASE " + database);
    await admin.end();
  }
});
