import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { createServer } from "node:http";
import { serviceCredential } from "../../src/infrastructure/inference/credentials.js";
import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBusinessApi } from "../../src/runtime/application.js";
import { contextHistory } from "../../src/runtime/context-history.js";
import { JobsFacade } from "../../src/runtime/jobs.js";
import {
  readActiveModelSnapshot,
  syncModelsOnce,
} from "../../src/runtime/model-sync.js";
import { createManagementApp } from "../../../service-admin-server/src/api/app.ts";
import { ModelCatalogService } from "../../../service-admin-server/src/business/model-catalog.ts";
import {
  ModelDelivery,
  createModelNodeGrantValidator,
} from "../../../service-admin-server/src/business/model-delivery.ts";
import { PgModelCatalogStore } from "../../../service-admin-server/src/data/model-catalog.ts";
import { PgModelDelivery } from "../../../service-admin-server/src/data/model-delivery.ts";
import { ModerationService } from "../../src/business/moderation/service.js";

test(
  "Platform HTTP publication reaches Client snapshot and full Worker; unauthorized node and withdrawal deny upstream",
  { timeout: 30000 },
  async () => {
    const cluster = { config: { host: "127.0.0.1", database: "postgres" } };
    const admin = new pg.Pool(cluster.config);
    const database = "admission_worker_" + randomUUID().replaceAll("-", "");
    const directory = mkdtempSync(join(tmpdir(), "admission-worker-"));
    const key = join(directory, "key");
    writeFileSync(key, "e".repeat(64), { mode: 0o600 });
    let supplierCalls = 0;
    let supplierText = "done";
    const moderationPolicyVersion = "worker-policy-1";
    const moderatedRequests = new Set<string>();
    const moderation = new ModerationService(
      [{ref: "g", version: moderationPolicyVersion, mode: "enforce"}],
      {check: async input => ({
        suggestion: input.text === "watch input" ? "watch" : input.text === "synthetic rejected output" ? "block" : "pass",
        request_id: input.operation_id, labels: [], risk_level: null,
      })},
      {save: async () => {}},
    );
    const gateway = createServer((req, res) => {
      if (req.url === "/internal/v1/inference-moderation") {
        let text = "";
        req.on("data", (chunk) => {
          text += chunk;
        });
        req.on("end", async () => {
          const body = JSON.parse(text);
          assert.equal(
            body.expected_policy_version,
            moderatedRequests.has(body.request_id) ? moderationPolicyVersion : undefined,
            "Worker must bind output moderation to its input policy version",
          );
          moderatedRequests.add(body.request_id);
          res.setHeader("content-type", "application/json");
          res.end(
            JSON.stringify({
              code: "ok",
              data: await moderation.check(body),
            }),
          );
        });
        return;
      }
      if (req.url === "/gateway/v1/configurations") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ default: "app", items: [{ id: "app" }] }));
        return;
      }
      if (req.url === "/internal/v1/inference") {
        supplierCalls++;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: supplierText } }],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          }),
        );
        return;
      }
      if (req.url?.includes("execution-policy")) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ configuration_id: "app", messages: [] }));
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          tenant_id: "tenant",
          user_id: "a",
          token_id: "t",
          application_id: "app",
          scopes: ["chat:text", "history:read", "history:write"],
        }),
      );
    });
    await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", r));
    const upstream = `http://127.0.0.1:${(gateway.address() as any).port}`;
    let workerApp: any;
    let app: any;
    const facades: JobsFacade[] = [];
    let created = false;
    let platform: any;
    let platformPool: any;
    try {
      await admin.query("CREATE DATABASE " + database);
      created = true;
      app = createBusinessApi({
        postgres: { ...cluster.config, database },
        schema: "worker_test",
        upstream: "http://127.0.0.1:1",
        credentialFile: key,
        assetStorage: null,
        role: "migration",
      });
      await app.ready;
      const db = app.db;
      const account = (
        await db.query(
          "INSERT INTO accounts(id,tenant_id,upstream_user_id) VALUES('a','tenant','a') RETURNING *",
        )
      ).rows[0];
      Object.assign(account, {
        credential: "test-token-123",
        grants: ["chat:text", "history:read", "history:write"],
      });
      await app.billing.setPrice(
        "qwen3.7-plus",
        { mode: "per_success", unit_price: 7, max_charge: 100, enabled: true, revision: 0 },
        "fixture",
      );
      await app.billing.credit(account, { operationId: "fixture-credit", amount: 1000, reason: "fixture" });
      const financialState = async () => ({
        wallets: (await db.query("SELECT * FROM worker_test_billing.wallets ORDER BY tenant_id,user_id")).rows,
        entries: (await db.query("SELECT * FROM worker_test_billing.entries ORDER BY id")).rows,
        executions: (await db.query("SELECT * FROM worker_test_billing.executions ORDER BY request_id")).rows,
        providers: (await db.query("SELECT * FROM provider_executions ORDER BY request_id")).rows,
      });
      const baseline = await financialState();
      assert.equal(String(baseline.wallets[0].balance), "1000");
      assert.equal(String(baseline.wallets[0].held), "0");
      assert.equal(baseline.entries.length, 1);
      assert.equal(baseline.executions.length, 0);
      assert.equal(baseline.providers.length, 0);
      const target = { tenant_id: "tenant", node_id: "node" };
      platformPool = new pg.Pool({ ...cluster.config, database });
      const catalog = new PgModelCatalogStore(platformPool);
      await catalog.initialize();
      // Global delivery sequence deliberately differs from model publication version.
      await platformPool.query(
        "ALTER SEQUENCE platform_model_sequence RESTART WITH 101",
      );
      const token = "p".repeat(64);
      const registry = [
        {
          ...target,
          token_sha256: createHash("sha256").update(token).digest("hex"),
          model_grants: [
            {
              model_id: "qwen3.7-plus",
              configuration_ids: ["app"],
              capabilities: ["text"],
            },
          ],
        },
        {
          tenant_id: "tenant",
          node_id: "denied",
          token_sha256: createHash("sha256")
            .update("d".repeat(64))
            .digest("hex"),
          model_grants: [],
        },
      ];
      const delivery = new ModelDelivery(
        new PgModelDelivery(platformPool),
        async () => registry,
      );
      const management = createManagementApp(
        {
          authenticate: async () => ({ id: "test", role: "superadmin" }),
        } as any,
        { clean: (v: any) => v },
        {
          modelDelivery: delivery,
          modelCatalog: new ModelCatalogService(
            catalog,
            createModelNodeGrantValidator(async () => registry),
            async () => {},
          ),
        },
      );
      platform = management.listen(0, "127.0.0.1");
      await new Promise<void>((r) => platform.once("listening", r));
      const origin = `http://127.0.0.1:${platform.address().port}`;
      const write = async (path: string, body: any) => {
        const response = await fetch(origin + "/api/model-catalog/" + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        assert.equal(response.status, 200, await response.text());
      };
      await write("providers/lingxin/changes", {
        revision: 0,
        display_name: "Synthetic",
        credential_ref: "synthetic",
        enabled: true,
        reason: "isolated fixture",
        affected_models: [],
      });
      await write("qwen3.7-plus/draft", {
        revision: 0,
        reason: "isolated fixture",
        model: {
          id: "qwen3.7-plus",
          display_name: "Test",
          provider_id: "lingxin",
          upstream_model: "qwen3.7-plus",
          credential_ref: "synthetic",
          provider_enabled: true,
          context_tokens: 4096,
          output_tokens: 200,
          thinking_levels: [],
          capabilities: ["text"],
          pricing_ref: "price:qwen3.7-plus:1",
          guardrail_policy_ref: "g",
          scopes: [
            {
              tenant_id: "tenant",
              node_ids: ["node"],
              configuration_ids: ["app"],
              capabilities: ["text"],
            },
          ],
        },
      });
      const publish = async (revision: number, action: string) =>
        write("qwen3.7-plus/publications", {
          revision,
          action,
          reason: "isolated fixture",
        });
      const sync = async () => {
        await syncModelsOnce(db.pool, { origin, ...target, token }, db.schema);
        const local = (
          await db.query(
            "SELECT * FROM client_model_snapshots WHERE tenant_id=$1 AND node_id=$2",
            [target.tenant_id, target.node_id],
          )
        ).rows[0];
        const event = await (
          await fetch(origin + "/internal/v1/model-distribution/latest", {
            headers: { Authorization: "Bearer " + token },
          })
        ).json();
        assert.equal(local.sequence, event.event.sequence);
        assert.equal(local.digest, event.event.digest);
        assert.equal(local.acked, true);
        const receipt = (
          await platformPool.query(
            "SELECT sequence::text, digest, acknowledged_at FROM platform_model_outbox WHERE event_id=$1",
            [event.event.event_id],
          )
        ).rows[0];
        assert.equal(receipt.sequence, local.sequence);
        assert.equal(receipt.digest, local.digest);
        assert.ok(receipt.acknowledged_at);
        const status = (await catalog.deliveryStatus()).find(
          (row) => row.node_id === target.node_id,
        )!;
        assert.equal(status.target_sequence, local.sequence);
        assert.equal(status.applied_sequence, local.sequence);
        assert.equal(status.state, "confirmed");
        const published = JSON.parse(local.payload);
        assert.equal(published.tenant_id, target.tenant_id);
        assert.equal(published.node_id, target.node_id);
        for (const model of published.models) {
          assert.equal(model.id, "qwen3.7-plus");
          assert.equal(model.upstream_model, "qwen3.7-plus");
          const item = await catalog.read(model.id);
          assert.equal(model.version, item!.item.published_version);
          assert.notEqual(model.version, Number(local.sequence));
        }
        assert.equal(
          createHash("sha256").update(local.payload).digest("hex"),
          local.digest,
        );
      };
      await publish(1, "publish");
      await sync();
      assert.equal(
        await syncModelsOnce(
          db.pool,
          {
            origin,
            tenant_id: "tenant",
            node_id: "denied",
            token: "d".repeat(64),
          },
          db.schema,
        ),
        "empty",
      );

      const make = (executionEnabled: boolean) => {
        const jobs = new JobsFacade({
          db,
          executionEnabled,
          modelTarget: target,
          credential: serviceCredential(key),
          identity: { authenticate: async () => account },
          inference: {
            budget: async () => ({}),
            generate: async () => {
              throw Error("client cannot execute");
            },
            cancel: async () => {},
          },
        });
        facades.push(jobs);
        return jobs;
      };
      const submit = make(false);
      const first = await submit.assist(
        account,
        "polish",
        { text: "first", configuration_id: "app" },
        randomUUID(),
      );
      const stored = (
        await db.query("SELECT input FROM generation_jobs WHERE id=$1", [
          first.id,
        ])
      ).rows[0].input;
      assert.deepEqual(stored.model_target, target);
      const existing = (
        await db.query(
          `INSERT INTO conversations(id,account_id,title,kind,work_snapshot,configuration_id)
         VALUES('old-conversation','a','existing','character',$1,'app') RETURNING *`,
          [
            JSON.stringify({
              kind: "character",
              name: "Existing",
              content: {},
            }),
          ],
        )
      ).rows[0];
      await db.query(`INSERT INTO messages(id,conversation_id,seq,role,content)
        VALUES('old-message','old-conversation',1,'assistant','existing history')`);
      const beforeMessages = (
        await db.query(
          "SELECT * FROM messages WHERE conversation_id='old-conversation' ORDER BY seq",
        )
      ).rows;
      const oldTurn = await submit.enqueue(
        account,
        existing.id,
        "turn",
        {
          expected_revision: existing.revision,
          input: { text: "continue existing conversation" },
        },
        randomUUID(),
      );
      assert.equal(oldTurn.status, "pending");
      await publish(2, "disable");
      await sync();
      workerApp = createBusinessApi({
        postgres: { ...cluster.config, database },
        schema: "worker_test",
        upstream,
        credentialFile: key,
        assetStorage: null,
        role: "worker",
        workerMode: "full",
        modelTarget: target,
        inferenceModerationPeer: { origin: upstream, token: "x".repeat(32) },
      });
      await workerApp.ready;
      assert.equal(await workerApp.health(), true);
      const finish = async (id: string) => {
        for (let i = 0; i < 200; i++) {
          const job = await submit.get(account, id);
          if (["failed", "completed", "cancelled"].includes(job.status))
            return job;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw Error("worker did not finish");
      };
      const rejected = await finish(first.id);
      assert.equal(rejected.status, "failed");
      assert.equal(rejected.error?.code, "model_not_available");
      assert.equal(supplierCalls, 0);
      const oldRejected = await finish(oldTurn.id);
      assert.equal(oldRejected.status, "failed");
      assert.equal(oldRejected.error?.code, "model_not_available");
      assert.equal(supplierCalls, 0);
      const afterConversation = (
        await db.query(
          "SELECT * FROM conversations WHERE id='old-conversation'",
        )
      ).rows[0];
      assert.equal(afterConversation.revision, existing.revision);
      assert.deepEqual(
        (
          await db.query(
            "SELECT * FROM messages WHERE conversation_id='old-conversation' ORDER BY seq",
          )
        ).rows,
        beforeMessages,
      );
      assert.deepEqual(await financialState(), baseline);
      const readable = await contextHistory(db, afterConversation, null);
      assert.equal(readable.messages[0].id, "old-message");
      assert.equal(readable.messages[0].content, "existing history");
      await workerApp.close();
      workerApp = undefined;
      await publish(3, "publish");
      await sync();
      const deniedTarget = { ...target, node_id: "denied" };
      assert.equal(
        await syncModelsOnce(
          db.pool,
          { origin, ...deniedTarget, token: "d".repeat(64) },
          db.schema,
        ),
        "empty",
      );
      assert.equal(
        await readActiveModelSnapshot(db.pool, db.schema, deniedTarget),
        null,
      );
      const denied = await submit.assist(
        account,
        "polish",
        { text: "wrong node", configuration_id: "app" },
        randomUUID(),
      );
      await db.query(
        "UPDATE generation_jobs SET input=jsonb_set(input,'{model_target}', $2::jsonb) WHERE id=$1",
        [denied.id, JSON.stringify({ ...target, node_id: "denied" })],
      );
      workerApp = createBusinessApi({
        postgres: { ...cluster.config, database },
        schema: "worker_test",
        upstream,
        credentialFile: key,
        assetStorage: null,
        role: "worker",
        workerMode: "full",
        modelTarget: target,
        inferenceModerationPeer: { origin: upstream, token: "x".repeat(32) },
      });
      await workerApp.ready;
      assert.equal(
        (await finish(denied.id)).error?.code,
        "model_not_available",
      );
      assert.equal(supplierCalls, 0);
      assert.deepEqual(await financialState(), baseline);
      const second = await submit.assist(
        account,
        "polish",
        { text: "second", configuration_id: "app" },
        randomUUID(),
      );
      assert.equal((await finish(second.id)).status, "completed");
      assert.equal(supplierCalls, 1);
      const watched = await submit.assist(account, "polish", {text: "watch input", configuration_id: "app"}, randomUUID());
      const watchOutcome = await finish(watched.id);
      assert.equal(watchOutcome.status, "failed");
      assert.equal(watchOutcome.error?.code, "inference_moderation_unconfirmed");
      assert.equal(supplierCalls, 1);
      supplierText = "synthetic rejected output";
      const blocked = await submit.assist(account, "polish", {text: "normal input", configuration_id: "app"}, randomUUID());
      const blockOutcome = await finish(blocked.id);
      assert.equal(blockOutcome.status, "failed");
      assert.equal(blockOutcome.error?.code, "inference_moderation_unconfirmed");
      assert.ok(!JSON.stringify(blockOutcome).includes(supplierText));
      assert.equal(supplierCalls, 2);
      assert.equal(
        (await finish(denied.id)).error?.code,
        "model_not_available",
      );
      assert.equal(supplierCalls, 2);
    } finally {
      await Promise.allSettled(facades.map((f) => f.close()));
      if (workerApp) await workerApp.close();
      if (app) await app.close();
      await new Promise<void>((r) => gateway.close(() => r()));
      if (platform) await new Promise<void>((r) => platform.close(r));
      if (platformPool) await platformPool.end();
      if (created) await admin.query("DROP DATABASE " + database);
      await admin.end();

      rmSync(directory, { recursive: true, force: true });
    }
  },
);
