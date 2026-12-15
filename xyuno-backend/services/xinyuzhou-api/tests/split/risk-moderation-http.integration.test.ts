import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import express from "express";
import { randomUUID } from "node:crypto";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { PgRiskReviewStore } from "../../src/data/security-audit/risk-reviews.js";
import { PgModerationStore } from "../../src/data/security-audit/moderation.js";
import { RiskReviews } from "../../src/business/security-audit/risk-reviews.js";
import { ModerationService } from "../../src/business/moderation/service.js";
import { GatewayTextDetector } from "../../src/infrastructure/security-audit/text-detector.js";
import { registerModeration } from "../../src/api/security-audit/moderation.js";
import { riskReviewAdmin } from "../../src/api/security-audit/risk-reviews.js";
import { moderatedInference } from "../../src/runtime/inference-moderation.js";
import type { RuntimeInference } from "../../src/runtime/application.js";
import type { ModelAdmission } from "../../src/business/inference/model-admission.js";
import type { AdminRequest } from "../../src/api/router.js";
async function serve(app: express.Express) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (
    server.address() as {
      port: number;
    }
  ).port;
  return {
    origin: "http://127.0.0.1:" + port,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
test("inference HTTP moderation to R4 audit and authorized manual risk review", async () => {
  const admin = new pg.Client({ host: "127.0.0.1", database: "postgres" });
  await admin.connect();
  const name = "risk_http_" + randomUUID().replaceAll("-", "");
  await admin.query("CREATE DATABASE " + name + " TEMPLATE template0");
  const db = new Database({ host: "127.0.0.1", database: name });
  const resources: Array<{
    close: () => Promise<void>;
  }> = [];
  try {
    await migrateCaseSchema(db);
    const secret = "PRIVATE_OUTPUT_" + randomUUID();
    let detections = 0;
    const gatewayApp = express();
    gatewayApp.use(express.json());
    gatewayApp.post("/detect", (req, res) => {
      assert.equal(req.headers.authorization, "Bearer gateway-secret");
      detections++;
      const output =
        req.body.service === "response_security_check_pro" ||
        req.body.text === "risky input";
      res.json({
        Code: 200,
        RequestId: "detection-" + detections,
        Data: {
          Suggestion: output ? "block" : "pass",
          RiskLevel: output ? "R4" : "R0",
          Labels: output ? ["serious-risk"] : [],
        },
      });
    });
    const gateway = await serve(gatewayApp);
    resources.push(gateway);
    const service = new ModerationService(
      [{ ref: "policy", mode: "enforce" }],
      new GatewayTextDetector(gateway.origin + "/detect", "gateway-secret"),
      new PgModerationStore(db),
    );
    const reviews = new RiskReviews(new PgRiskReviewStore(db));
    const app = express();
    app.use(express.json());
    // The fixture supplies known authenticated identities at the ingress boundary.
    const actors: Record<string, AdminRequest["actor"]> = {
      root: { id: "root", role: "superadmin" },
      ordinary: { id: "r", role: "reviewer", tenant_id: "t" },
      specialist: {
        id: "s",
        role: "reviewer",
        tenant_id: "t",
        permissions: ["product.security-risk.review"],
      },
      foreign: {
        id: "f",
        role: "reviewer",
        tenant_id: "other",
        permissions: ["product.security-risk.review"],
      },
    };
    app.use((req, res, next) => {
      if (
        req.path.startsWith("/internal/") &&
        req.headers.authorization !== "Bearer " + "x".repeat(40)
      ) {
        res.status(401).end();
        return;
      }
      next();
    });
    registerModeration(app, service, async () => {});
    app.use(
      "/admin/v1/product/security-audit/risk-reviews",
      async (req, res, next) => {
        try {
          const actor = actors[String(req.headers["x-fixture-actor"])];
          if (!actor) {
            res.status(401).end();
            return;
          }
          const url = new URL(req.originalUrl, "http://localhost");
          res.json(
            await riskReviewAdmin(reviews, {
              actor,
              method: req.method,
              path: url.pathname,
              url,
              body: req.body,
            }),
          );
        } catch (error) {
          next(error);
        }
      },
    );
    app.use((error: any, _req: any, res: any, _next: any) =>
      res.status(error.status ?? 500).json({ code: error.code ?? "error" }),
    );
    const http = await serve(app);
    resources.push(http);
    const source = {
      generate: async () => ({ text: secret }),
      budget: async () => ({}),
      cancel: async () => {},
    } as unknown as RuntimeInference;
    const admission = {
      current: async () => ({
        tenant_id: "t",
        models: [{ id: "model", version: 1, guardrail_policy_ref: "policy" }],
      }),
    } as unknown as ModelAdmission;
    const inference = moderatedInference(source, admission, {
      origin: http.origin,
      token: "x".repeat(40),
    });
    const run = () =>
      inference.generate(
        { id: "a", tenant_id: "t" } as any,
        {
          model: "model",
          messages: [{ role: "user", content: "ordinary question" }],
        } as any,
        { requestId: "request", signal: new AbortController().signal } as any,
      );
    await assert.rejects(run());
    await assert.rejects(run());
    assert.equal(detections, 2, "replay must not call detector again");
    const base = http.origin + "/admin/v1/product/security-audit/risk-reviews";
    const call = async (path = "", who = "root", body?: unknown) =>
      fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: { "x-fixture-actor": who, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
    assert.equal((await call("", "ordinary")).status, 403);
    const uiDefault = (await (await call("?page=1&account_id=")).json()) as any;
    assert.equal(uiDefault.items.length, 1);
    const whitespace = (await (
      await call("?page=1&account_id=%20%20&tenant_id=%20")
    ).json()) as any;
    assert.equal(whitespace.items.length, 1);
    assert.equal((await call("?audit_record_id=%20")).status, 400);
    const listing = (await (
      await call("?account_id=a", "specialist")
    ).json()) as any;
    assert.equal(listing.items.length, 1);
    const order = listing.items[0];
    assert.equal(order.direction, "output");
    assert.equal((await call("/" + order.id, "foreign")).status, 404);
    const detail = (await (await call("/" + order.id)).json()) as any;
    assert.equal(detail.evidence.model_id, "model");
    assert.equal(detail.evidence.policy_ref, "policy");
    assert.equal(detail.evidence.risk_level, "R4");
    const decision = (await (
      await call("/" + order.id + "/decision", "specialist", {
        revision: 0,
        conclusion: "confirmed",
        reason: "人工确认模型输出风险",
      })
    ).json()) as any;
    assert.equal(decision.counts_as_user_violation, false);
    assert.equal(
      (
        await call("/" + order.id + "/decision", "specialist", {
          revision: 0,
          conclusion: "dismissed",
          reason: "重复",
        })
      ).status,
      409,
    );
    const summary = (await (await call("?account_id=a")).json()) as any;
    assert.equal(summary.summary.confirmed_user_violations, 0);
    assert.equal(summary.summary.model_output_confirmed, 1);
    const inputBody = {
      operation_id: "same-operation",
      request_id: "input-request",
      tenant_id: "t",
      account_id: "a",
      model_id: "model",
      model_version: "1",
      policy_ref: "policy",
      direction: "input",
      text: "risky input",
    };
    for (const input_attribution of ["mixed_context", "current_user"]) {
      const response = await fetch(
        http.origin + "/internal/v1/inference-moderation",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + "x".repeat(40),
            "content-type": "application/json",
          },
          body: JSON.stringify({ ...inputBody, input_attribution }),
        },
      );
      assert.equal(response.status, 200);
    }
    const three = (await (await call("?account_id=a")).json()) as any;
    assert.equal(
      three.items.length,
      3,
      "same request distinct attribution must not share claim",
    );
    for (const row of three.items.filter((x: any) => x.direction === "input")) {
      const before = (await (await call("/" + row.id)).json()) as any;
      const decided = (await (
        await call("/" + row.id + "/decision", "specialist", {
          revision: 0,
          conclusion: "confirmed",
          reason: "人工复核输入归因",
        })
      ).json()) as any;
      assert.equal(
        decided.counts_as_user_violation,
        before.evidence.input_attribution === "current_user",
      );
    }
    const filtered = (await (
      await call(
        "?audit_record_id=" + encodeURIComponent(order.audit_record_id),
      )
    ).json()) as any;
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.summary.confirmed, 1);
    assert.equal(
      three.items.filter(
        (x: any) => x.evidence?.input_attribution === "mixed_context",
      ).length,
      1,
    );
    const final = (await (await call("?account_id=a")).json()) as any;
    assert.equal(final.summary.confirmed_user_violations, 1);
    assert.equal(final.summary.model_output_confirmed, 1);
    const stored = (
      await db.query(
        "SELECT row_to_json(r) data FROM business_archive.security_audit_records r",
      )
    ).rows;
    assert.equal(stored.length, 4);
    assert.ok(!JSON.stringify(stored).includes(secret));
    assert.ok(!JSON.stringify(detail).includes(secret));
  } finally {
    for (const resource of resources.reverse()) await resource.close();
    await db.pool.end();
    await admin.query("DROP DATABASE " + name);
    await admin.end();
  }
});
