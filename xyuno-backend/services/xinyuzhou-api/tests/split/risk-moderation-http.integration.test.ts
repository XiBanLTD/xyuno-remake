import { spawn } from "node:child_process";
import test from "node:test";
import { SecurityAudit } from "../../src/business/security-audit/service.js";
import { PgAuditStore } from "../../src/data/security-audit/repository.js";
import { securityAuditAdmin } from "../../src/api/security-audit/admin.js";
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
import { createAdminIngress, type AdminRequest } from "../../src/api/router.js";
import { createAdminAuthorization } from "../../src/runtime/admin-authorization.js";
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
      const fixture = /^fixture-(R[0-3])$/.exec(req.body.text);
      const level = output ? "R4" : fixture?.[1] ?? "R0";
      res.json({
        Code: 200,
        RequestId: "detection-" + detections,
        Data: {
          Suggestion: level === "R4" || level === "R3" ? "block" : level === "R2" ? "review" : "pass",
          RiskLevel: level,
          Labels: output ? ["serious-risk"] : [],
        },
      });
    });
    const gateway = await serve(gatewayApp);
    resources.push(gateway);
    const service = new ModerationService(
      [{ ref: "policy", mode: "enforce", version: "8" }],
      new GatewayTextDetector(gateway.origin + "/detect", "gateway-secret"),
      new PgModerationStore(db),
    );
    const reviews = new RiskReviews(new PgRiskReviewStore(db));
    for (const [level, allowed] of [["R0", true], ["R1", true], ["R2", false], ["R3", false]] as const) {
      const id = "private-" + level;
      const result = await service.check({ operation_id: id, request_id: id, tenant_id: "t", account_id: "a", model_id: "model", model_version: "1", policy_ref: "policy", direction: "input", input_attribution: "current_user", text: "fixture-" + level });
      assert.equal(result.allowed, allowed);
    }
    assert.equal((await db.transaction(c => c.query("SELECT count(*)::int n FROM business_archive.risk_reviews"))).rows[0].n, 0, "private R0–R3 input must not auto-dispatch a manual review");
    detections = 0;
    const audit = new SecurityAudit(new PgAuditStore(db), { configured: () => false, read: async () => { throw new Error("No provider access in HTTP fixture"); } });
    const app = express();
    app.use(express.json());
    // A loopback management fixture supplies principals through the normal bootstrap/authentication path.
    const actors: Record<string, AdminRequest["actor"]> = {
      root: { id: "root", role: "superadmin" },
      ordinary: { id: "r", role: "admin", tenant_id: "t" },
      exporter: { id: "e", role: "admin", tenant_id: "t", permissions: ["product.security-audit.export"] },
      specialist: {
        id: "s",
        role: "dealer",
        tenant_id: "t",
        permissions: ["product.security-risk.review","product.security-audit.content"],
      },
      foreign: {
        id: "f",
        role: "dealer",
        tenant_id: "other",
        permissions: ["product.security-risk.review"],
      },
    };
    const authorization = (who: string) => "Bearer fixture-" + who;
    const managementApp = express();
    managementApp.get("/api/bootstrap", (req, res) => {
      const entry = Object.entries(actors).find(([name]) => req.get("Authorization") === authorization(name));
      if (!entry) res.sendStatus(401);
      else res.json({ principal: entry[1] });
    });
    const management = await serve(managementApp);
    resources.push(management);
    const adminIngress = createAdminIngress(createAdminAuthorization(management.origin), undefined, async input =>
      input.path.startsWith("/admin/v1/product/security-audit/risk-reviews")
        ? riskReviewAdmin(reviews, input) : securityAuditAdmin(audit, input),
    );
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
    app.use("/admin/v1/product/security-audit", async (req, res) => {
      const url = new URL(req.originalUrl, "http://localhost");
      res.json(await adminIngress(req, url, req.body, res));
    });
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
        headers: { authorization: authorization(who), "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
    assert.equal((await call("", "ordinary")).status, 403);
    assert.equal((await call("", "user-sk")).status, 401);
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
    const recordUrl = http.origin + "/admin/v1/product/security-audit/records/" + encodeURIComponent(order.audit_record_id);
    const r4Response = await fetch(http.origin + "/admin/v1/product/security-audit/records?risk_level=R4", {headers: {authorization: authorization("specialist")}});
    assert.equal(r4Response.status, 200);
    const r4 = await r4Response.json() as any;
    assert.ok(r4.items.some((row: any) => row.id === order.audit_record_id));
    const recordBefore = await (await fetch(recordUrl, {headers: {authorization: authorization("specialist")}})).json();
    assert.equal((await fetch(recordUrl, {headers: {authorization: authorization("foreign")}})).status, 404);
    const auditBase = http.origin + "/admin/v1/product/security-audit";
    const ordinaryAudit = (path: string) => fetch(auditBase + path, {headers: {authorization: authorization("ordinary")}});
    assert.equal((await ordinaryAudit("/records/" + encodeURIComponent(order.audit_record_id))).status, 404);
    assert.equal((await call("/" + order.id, "ordinary")).status, 403);
    for (const path of ["/records?risk_level=R4", "/dashboard/records?audit_source=realtime"]) {
      const response = await ordinaryAudit(path);
      assert.equal(response.status, 200);
      const result = await response.json() as {items: {id: string}[]};
      assert.ok(!result.items.some(row => row.id === order.audit_record_id));
    }
    for (const path of ["/records/export?risk_level=R4", "/dashboard/records/export?audit_source=realtime"]) {
      assert.equal((await ordinaryAudit(path)).status,403);
      const response = await fetch(auditBase + path,{headers:{authorization:authorization("exporter")}});
      assert.equal(response.status, 200);
      assert.ok(!JSON.stringify(await response.json()).includes(order.audit_record_id));
    }
    assert.equal((await fetch(recordUrl+"/content",{headers:{authorization:authorization("specialist")}})).status,404);
    const account = await (await ordinaryAudit("/users/a")).json() as {recent_records: {id: string}[]};
    assert.ok(!account.recent_records.some(row => row.id === order.audit_record_id));
    // 无风险档案权限的汇总与明细同口径：R4 既不进 by_risk，也不计入 total。
    const dashboard = await (await ordinaryAudit("/dashboard?audit_source=realtime")).json() as {total: number; by_risk: {name: string; count: number}[]};
    assert.ok(!dashboard.by_risk.some(item => item.name === "R4"));
    const ordinaryDetail = await (await ordinaryAudit("/dashboard/records?audit_source=realtime")).json() as {total: number};
    assert.equal(dashboard.total, ordinaryDetail.total);
    const specialistDashboard = await (await fetch(auditBase + "/dashboard?audit_source=realtime", {headers: {authorization: authorization("specialist")}})).json() as {total: number; by_risk: {name: string; count: number}[]};
    assert.ok(specialistDashboard.by_risk.some(item => item.name === "R4" && item.count === 1));
    assert.equal(specialistDashboard.total, dashboard.total + 1);
    const linked = await (await call("?audit_record_id=" + encodeURIComponent(order.audit_record_id), "specialist")).json() as any;
    assert.deepEqual(linked.items.map((row: any) => row.id), [order.id]);
    const evidenceBefore = detail.evidence;
    const record = recordBefore as any;
    for (const key of ["suggestion", "service_code", "data_id"]) assert.deepEqual(evidenceBefore[key], record[key]);
    for (const key of ["policy_version", "mode", "status", "direction", "content_sha256", "operation_id", "request_id", "model_version"]) assert.equal(evidenceBefore[key], record.raw[key]);
    assert.equal(evidenceBefore.allowed, false);
    assert.equal(typeof evidenceBefore.allowed, "boolean");
    assert.equal(evidenceBefore.policy_version, "8");
    assert.match(evidenceBefore.content_sha256, /^[a-f0-9]{64}$/);
    for (const who of ["ordinary", "foreign"]) {
      assert.equal((await call("/" + order.id + "/decision", who, {revision: 0, conclusion: "confirmed", reason: "unauthorized"})).status, who === "ordinary" ? 403 : 409);
    }
    assert.equal((await (await call("/" + order.id)).json() as any).revision, 0);
    const decision = (await (
      await call("/" + order.id + "/decision", "specialist", {
        revision: 0,
        conclusion: "confirmed",
        reason: "人工确认模型输出风险",
      })
    ).json()) as any;
    assert.equal(decision.counts_as_user_violation, false);
    assert.equal(decision.state, "confirmed");
    assert.equal(decision.reviewer_id, "s");
    assert.equal(decision.reason, "人工确认模型输出风险");
    assert.equal(decision.revision, 1);
    assert.ok(Number.isFinite(Date.parse(decision.decided_at)));
    assert.deepEqual(decision.evidence, evidenceBefore);
    assert.deepEqual(await (await fetch(recordUrl, {headers: {authorization: authorization("specialist")}})).json(), recordBefore);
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
    const extraResponse = await fetch(http.origin + "/internal/v1/inference-moderation", {
      method: "POST", headers: {authorization: "Bearer " + "x".repeat(40), "content-type": "application/json"},
      body: JSON.stringify({...inputBody, operation_id: "concurrent-decision", request_id: "concurrent-request", input_attribution: "current_user"}),
    });
    assert.equal(extraResponse.status, 200);
    const pending = (await (await call("?account_id=a")).json() as any).items.find((row: any) => row.state === "pending");
    assert.ok(pending);
    const concurrent = await Promise.all([1, 2].map(() => call("/" + pending.id + "/decision", "specialist", {revision: 0, conclusion: "dismissed", reason: "并发驳回复核"})));
    assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
    const dismissed = await (await call("/" + pending.id)).json() as any;
    assert.equal(dismissed.state, "dismissed");
    assert.equal(dismissed.revision, 1);
    assert.equal(dismissed.counts_as_user_violation, false);
    assert.equal((await (await call("?account_id=a")).json() as any).summary.confirmed_user_violations, 1);
    const stored = (
      await db.query(
        "SELECT row_to_json(r) data FROM business_archive.security_audit_records r",
      )
    ).rows;
    assert.equal(stored.length, 9);
    for (const direction of ['input', 'output']) {
      const audits = stored.filter(row => row.data.raw.direction === direction);
      assert.ok(audits.length > 0, `persisted ${direction} audit exists`);
      for (const {data} of audits) {
        assert.equal(data.raw.policy_ref, 'policy');
        assert.equal(data.raw.policy_version, '8');
        assert.equal(data.raw.model_version, '1');
      }
    }
    assert.ok(!JSON.stringify(stored).includes(secret));
    assert.ok(!JSON.stringify(detail).includes(secret));
  } finally {
    for (const resource of resources.reverse()) await resource.close();
    await db.pool.end();
    await admin.query("DROP DATABASE " + name);
    await admin.end();
  }
});

test("HTTP PG moderation pins request policy and model across concurrent contexts", async () => {
  const admin = new pg.Client({host: "127.0.0.1", port: 5432, database: "postgres"});
  await admin.connect();
  const name = "risk_pin_" + randomUUID().replaceAll("-", "");
  await admin.query("CREATE DATABASE " + name + " TEMPLATE template0");
  const db = new Database({host: "127.0.0.1", port: 5432, database: name});
  let http: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    await migrateCaseSchema(db);
    let calls = 0;
    const policies = [
      {ref: "pin-policy", version: "8", mode: "enforce" as const},
      {ref: "observe-policy", version: "1", mode: "observe" as const},
    ];
    const service = new ModerationService(policies, {check: async () => {
      calls++;
      await new Promise(resolve => setTimeout(resolve, 30));
      return {suggestion: "pass", request_id: "fixture", labels: [], risk_level: "R0"};
    }}, new PgModerationStore(db));
    const audit = new SecurityAudit(new PgAuditStore(db), {configured: () => false, read: async () => {throw Error("fixture only");}});
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      if (req.headers.authorization !== "Bearer " + "z".repeat(40)) {res.status(401).end(); return;}
      next();
    });
    registerModeration(app, service, async () => {});
    app.use("/admin/v1/product/security-audit", async (req, res, next) => {
      try {
        const url = new URL(req.originalUrl, "http://localhost");
        res.json(await securityAuditAdmin(audit, {actor: {id: "root", role: "superadmin"}, method: req.method, path: url.pathname, url, body: req.body}));
      } catch (error) {next(error);}
    });
    app.use((error: any, _req: any, res: any, _next: any) => res.status(error.status ?? 500).json({code: error.code ?? "error"}));
    http = await serve(app);
    const headers = {authorization: "Bearer " + "z".repeat(40), "content-type": "application/json"};
    const secret = "private-pin-content-" + randomUUID();
    const input = {operation_id: "pin-input", request_id: "pin-request", tenant_id: "t", account_id: "a", model_id: "m", model_version: "1", policy_ref: "pin-policy", expected_policy_version: "8", direction: "input", input_attribution: "current_user", text: secret};
    const post = async (body: object) => {
      const response = await fetch(http!.origin + "/internal/v1/inference-moderation", {method: "POST", headers, body: JSON.stringify(body)});
      assert.equal(response.status, 200);
      return (await response.json() as any).data;
    };
    const concurrent = await Promise.all(Array.from({length: 6}, () => post(input)));
    assert.equal(calls, 1, "concurrent PG claims must not charge twice");
    assert.ok(concurrent.some(result => result.allowed));
    for (const result of concurrent) assert.equal(result.policy_version, "8");
    assert.equal((await post(input)).allowed, true);
    assert.equal(calls, 1);
    policies[0].version = "9";
    for (const change of [
      {},
      {operation_id: "pin-output", direction: "output", input_attribution: "model_output", expected_policy_version: "9"},
      {operation_id: "pin-mixed", input_attribution: "mixed_context", expected_policy_version: "9"},
      {operation_id: "pin-model", model_version: "2", expected_policy_version: "9"},
    ]) assert.equal((await post({...input, ...change})).allowed, false);
    assert.equal(calls, 1, "request version drift must fail before paid detection");
    const {expected_policy_version: _expected, ...first} = {...input, request_id: "no-expected"};
    assert.equal((await post(first)).policy_version, "9");
    policies[0].version = "10";
    assert.equal((await post({...first, direction: "output", input_attribution: "model_output", operation_id: "later"})).allowed, false);
    assert.equal(calls, 2);
    for (const scope of [{account_id: "another"}, {tenant_id: "another"}]) {
      assert.equal((await post({...input, ...scope, expected_policy_version: "10"})).allowed, true);
    }
    assert.equal(calls, 4);
    const legacyObserve = {
      ...input, request_id: "pre-routing-observe", operation_id: "pre-routing-observe",
      policy_ref: "observe-policy", expected_policy_version: "1",
    };
    assert.equal((await post(legacyObserve)).allowed, true);
    // M12 could persist an observe-mode R4 as approved. Reuse the stored evidence
    // across a process restart without calling the detector or releasing that input.
    await db.query(`
      UPDATE business_archive.security_audit_records
      SET risk_level='R4', suggestion='block', raw=raw-'routing_version'
      WHERE data_id=$1
    `, [legacyObserve.operation_id]);
    assert.equal((await post(legacyObserve)).allowed, false);
    assert.equal(calls, 5);
    const childCode = `
      import express from "express";
      import {Database} from "./src/data/database.ts";
      import {PgModerationStore} from "./src/data/security-audit/moderation.ts";
      import {ModerationService} from "./src/business/moderation/service.ts";
      import {registerModeration} from "./src/api/security-audit/moderation.ts";
      const db=new Database({host:"127.0.0.1",port:5432,database:${JSON.stringify(name)}});
      let calls=0;
      const service=new ModerationService([{ref:"pin-policy",version:"8",mode:"enforce"},{ref:"changed",version:"11",mode:"enforce"},{ref:"observe-policy",version:"1",mode:"observe"}],{check:async()=>{calls++;throw Error("unexpected detector");}},new PgModerationStore(db));
      const app=express();
      app.use((req,res,next)=>{if(req.headers.authorization!=="Bearer "+"z".repeat(40)){res.status(401).end();return;}next();});
      app.get("/count",(_req,res)=>res.json({calls}));
      registerModeration(app,service,async()=>{});
      const server=app.listen(0,"127.0.0.1",()=>process.stdout.write(JSON.stringify({port:server.address().port})));
      process.on("SIGTERM",()=>server.close(async()=>{await db.pool.end();process.exit(0);}));
    `;
    const child=spawn(process.execPath,["--import","tsx","--input-type=module","-e",childCode],{cwd:process.cwd(),stdio:["ignore","pipe","pipe"]});
    let stderr="";
    child.stderr.on("data",chunk=>{stderr+=chunk;});
    try {
      const port=await new Promise<number>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error("child timeout: "+stderr)),10000);
        child.once("exit",code=>{clearTimeout(timer);reject(Error("child exit "+code+stderr));});
        child.stdout.once("data",chunk=>{clearTimeout(timer);resolve(JSON.parse(String(chunk)).port);});
      });
      const childPost=async(body:object)=>{
        const response=await fetch("http://127.0.0.1:"+port+"/internal/v1/inference-moderation",{method:"POST",headers,body:JSON.stringify(body)});
        assert.equal(response.status,200);
        return (await response.json() as any).data;
      };
      assert.equal((await childPost(input)).allowed,true);
      assert.equal((await childPost(legacyObserve)).allowed,false);
      assert.equal((await childPost({...input,policy_ref:"changed",expected_policy_version:"11",operation_id:"child-output",direction:"output",input_attribution:"model_output"})).allowed,false);
      assert.equal((await childPost({...input,model_version:"2",operation_id:"child-model"})).allowed,false);
      assert.equal((await (await fetch("http://127.0.0.1:"+port+"/count",{headers})).json() as any).calls,0);
    } finally {
      const stopped=new Promise<void>(resolve=>child.once("exit",()=>resolve()));
      child.kill("SIGTERM");
      await stopped;
    }
    const listing = await fetch(http.origin + "/admin/v1/product/security-audit/records?account_id=a", {headers});
    assert.equal(listing.status, 200);
    const records = await listing.json() as any;
    assert.ok(records.items.length > 0);
    const persisted = (await db.query("SELECT row_to_json(r) data FROM business_archive.security_audit_records r")).rows;
    assert.equal(persisted[0].data.raw.policy_version, "8");
    assert.equal(persisted[0].data.raw.model_version, "1");
    assert.ok(!JSON.stringify(persisted).includes(secret));
  } finally {
    await http?.close();
    await db.pool.end();
    await admin.query("DROP DATABASE " + name);
    await admin.end();
  }
});
