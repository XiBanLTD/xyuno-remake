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
import { snapshotStore } from "../../src/data/model-sync.js";
import { synchronizeModels } from "../../src/business/model-sync.js";

test(
  "full application WorkerLease consumer honors queued node marker and withdrawal",
  { timeout: 30000 },
  async () => {
    const admin = new pg.Pool({ host: "127.0.0.1", database: "postgres" });
    const database = "admission_worker_" + randomUUID().replaceAll("-", "");
    const directory = mkdtempSync(join(tmpdir(), "admission-worker-"));
    const key = join(directory, "key");
    writeFileSync(key, "e".repeat(64), { mode: 0o600 });
    let supplierCalls = 0;
    const gateway = createServer((req, res) => {
      if(req.url === '/internal/v1/inference-moderation') {
        let text='';req.on('data',chunk=>{text+=chunk});req.on('end',()=>{const body=JSON.parse(text);res.setHeader('content-type','application/json');res.end(JSON.stringify({code:'ok',data:{allowed:true,operation_id:body.operation_id,direction:body.direction}}));});return;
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
            choices: [{ finish_reason: "stop", message: { content: "done" } }],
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
    try {
      await admin.query("CREATE DATABASE " + database);
      created = true;
      app = createBusinessApi({
        postgres: { host: "127.0.0.1", database },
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
      await app.billing.setPrice("qwen3.7-plus", {mode:"free",enabled:true,revision:0},"fixture");
      const target = { tenant_id: "tenant", node_id: "node" };
      const route = {
        id: "qwen3.7-plus",
        provider_id: "lingxin",
        upstream_model: "qwen3.7-plus",
        display_name: "Test",
        version: 1,
        context_tokens: 4096,
        output_tokens: 200,
        thinking_levels: [],
        pricing_ref: "price:qwen3.7-plus:1",
        guardrail_policy_ref: "g",
        permissions: [{ configuration_ids: ["app"], capabilities: ["text"] }],
      };
      const store = await snapshotStore(db.pool, db.schema, target);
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
                emergency: !models.length,
                digest: createHash("sha256").update(payload()).digest("hex"),
              },
            }),
            snapshot: async () => ({ payload: payload() }),
            acknowledge: async () => ({
              ok: true,
              lease_expires_at: new Date(Date.now() + 25000).toISOString(),
            }),
          },
          store,
        );
      await sync();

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
      sequence = "2";
      models = [];
      await sync();
      workerApp = createBusinessApi({
        postgres: { host: "127.0.0.1", database },
        schema: "worker_test",
        upstream,
        credentialFile: key,
        assetStorage: null,
        role: "worker",
        workerMode: "full",
        modelTarget: target,
        inferenceModerationPeer:{origin:upstream,token:"x".repeat(32)},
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
      const readable = await contextHistory(db, afterConversation, null);
      assert.equal(readable.messages[0].id, "old-message");
      assert.equal(readable.messages[0].content, "existing history");
      sequence = "3";
      models = [route];
      await sync();
      const second = await submit.assist(
        account,
        "polish",
        { text: "second", configuration_id: "app" },
        randomUUID(),
      );
      assert.equal((await finish(second.id)).status, "completed");
      assert.equal(supplierCalls, 1);
    } finally {
      await Promise.allSettled(facades.map((f) => f.close()));
      if (workerApp) await workerApp.close();
      if (app) await app.close();
      await new Promise<void>((r) => gateway.close(() => r()));
      if (created) await admin.query("DROP DATABASE " + database);
      await admin.end();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
