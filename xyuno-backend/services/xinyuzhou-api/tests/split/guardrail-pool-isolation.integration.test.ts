import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { BusinessError as HttpError } from "../../src/api/errors.js";
import { createHttpApp } from "../../src/api/http-app.js";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { createBusinessAdmin } from "../../src/runtime/business-admin.js";
import { temporaryPostgres } from "../helpers/postgres.mjs";

async function listen(server: Server) {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return {
        origin: "http://127.0.0.1:" + address.port,
        close: () => new Promise<void>((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
        }),
    };
}

// Tables the guardrail check reads and writes (requirement 4.3).
const guardrailTables = /guardrail_policy_changes|guardrail_policy_rate|moderation_requests|moderation_request_bindings|security_audit_records/;

test("guardrail checks use the guardrail pool and policy changes use the admin pool", { timeout: 20000 }, async t => {
    const postgres = temporaryPostgres();
    const db = new Database(postgres.config, "public");
    const cleanups: (() => Promise<void>)[] = [];
    t.after(async () => {
        try {
            for (const close of cleanups.reverse()) await close();
        } finally {
            try { await db.close(); } finally { postgres.close(); }
        }
    });
    await migrateCaseSchema(db);

    const token = randomUUID(), operator = randomUUID(), detectorToken = randomUUID();
    const detector = await listen(createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { data_id } = JSON.parse(Buffer.concat(chunks).toString());
        res.end(JSON.stringify({ Code: 200, RequestId: "detected-" + data_id, Data: { Suggestion: "pass", RiskLevel: "R0", Labels: [] } }));
    }));
    cleanups.push(detector.close);
    const management = await listen(createServer((req, res) => {
        const authenticated = req.headers.authorization === "Bearer " + operator;
        res.writeHead(authenticated ? 200 : 401, { "Content-Type": "application/json" });
        res.end(JSON.stringify(authenticated ? { principal: { id: "pool-operator", role: "superadmin" } } : {}));
    }));
    cleanups.push(management.close);
    const environment = {
        GUARDRAIL_ACTIVE_PROVIDER: "gateway",
        GUARDRAIL_GATEWAY_URL: detector.origin,
        GUARDRAIL_GATEWAY_TOKEN: detectorToken,
        GUARDRAIL_POLICIES_JSON: JSON.stringify([{ ref: "pool", version: "baseline", mode: "enforce" }]),
    };
    const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
    Object.assign(process.env, environment);
    let business;
    try {
        business = createBusinessAdmin(postgres.config, management.origin, undefined, undefined, token, undefined, undefined, 2);
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
    cleanups.push(business.close);
    const admin = await listen(createServer(createHttpApp(business, error => error instanceof HttpError ? error : undefined, "business-admin")));
    cleanups.push(admin.close);
    const ingress = await listen(business.caseListener(token));
    cleanups.push(ingress.close);
    await business.ready;

    // Record the pool and SQL of every query and transaction statement issued through Database.
    const seen: { pool: "admin" | "guardrail"; sql: string }[] = [];
    const note = (self: Database, sql: string) => seen.push({ pool: self === business.db ? "admin" : "guardrail", sql });
    const originalQuery = Database.prototype.query;
    const originalTransaction = Database.prototype.transaction;
    t.mock.method(Database.prototype, "query", function (this: Database, sql: string, args?: unknown[]) {
        note(this, sql);
        return originalQuery.call(this, sql, args);
    });
    t.mock.method(Database.prototype, "transaction", function (this: Database, fn: (client: any) => Promise<unknown>, options?: any) {
        const self = this;
        return originalTransaction.call(this, (client: any) => fn(new Proxy(client, {
            get(target, property) {
                if (property === "query") return (sql: string, ...rest: unknown[]) => { note(self, sql); return target.query(sql, ...rest); };
                const value = Reflect.get(target, property);
                return typeof value === "function" ? value.bind(target) : value;
            },
        })), options);
    });

    const scope = { tenant_id: "tenant-a", policy_ref: "pool", channel: "conversation", scene: "private_chat", direction: "input" };
    const change = await fetch(admin.origin + "/admin/v1/product/security-audit/guardrail-policies", {
        method: "PATCH",
        headers: { Authorization: "Bearer " + operator, "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, revision: 0, mode: "observe", timeout_ms: 1500, requests_per_minute: 100, reason: "pool isolation" }),
    });
    assert.equal(change.status, 200);
    const adminWrites = seen.filter(row => /guardrail_policy_changes/.test(row.sql));
    assert.ok(adminWrites.length > 0);
    assert.ok(adminWrites.every(row => row.pool === "admin"), "policy changes must stay on the admin pool");

    seen.length = 0;
    const response = await fetch(ingress.origin + "/internal/v1/inference-moderation", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
            ...scope, request_id: "pool-1", operation_id: "pool-1", account_id: "pool-account", model_id: "fixture", model_version: "1",
            text: "synthetic pool fixture", input_attribution: "current_user",
        }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.allowed, true);
    const touched = seen.filter(row => guardrailTables.test(row.sql));
    const guarded = touched.filter(row => row.pool === "guardrail").map(row => row.sql);
    for (const table of ["moderation_request_bindings", "moderation_requests", "guardrail_policy_changes", "guardrail_policy_rate"])
        assert.ok(guarded.some(sql => sql.includes(table)), table + " must be used on the guardrail pool");
    assert.ok(guarded.some(sql => /INSERT INTO business_archive\.security_audit_records/.test(sql)), "audit record must be saved on the guardrail pool");
    assert.deepEqual(touched.filter(row => row.pool === "admin").map(row => row.sql), [], "guardrail check must not use the admin pool");

    const names = (await db.query<{ application_name: string; count: string }>(
        "SELECT application_name,count(*) FROM pg_stat_activity WHERE application_name LIKE 'audit:%' GROUP BY 1")).rows;
    assert.ok(names.some(row => row.application_name.endsWith(":guardrail")), "guardrail pool connections must be named");
    assert.ok(names.some(row => !row.application_name.endsWith(":guardrail")), "admin pool connections must remain");
});
