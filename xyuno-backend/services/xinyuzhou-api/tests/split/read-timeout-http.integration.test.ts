import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { BusinessError as HttpError } from "../../src/api/errors.js";
import { createHttpApp } from "../../src/api/http-app.js";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { createBusinessAdmin } from "../../src/runtime/business-admin.js";
import { localCaseDatabase } from "../helpers/case-split-postgres.js";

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

const records = "/admin/v1/product/security-audit/dashboard/records";

/** Starts a business-admin on the given database with the guardrail detector and management auth stubbed on loopback. */
async function startBusinessAdmin(config: Parameters<typeof createBusinessAdmin>[0], readTimeoutMs: number | undefined, cleanups: (() => Promise<void>)[]) {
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
        res.end(JSON.stringify(authenticated ? { principal: { id: "timeout-operator", role: "superadmin" } } : {}));
    }));
    cleanups.push(management.close);
    const environment = {
        GUARDRAIL_ACTIVE_PROVIDER: "gateway",
        GUARDRAIL_GATEWAY_URL: detector.origin,
        GUARDRAIL_GATEWAY_TOKEN: detectorToken,
        GUARDRAIL_POLICIES_JSON: JSON.stringify([{ ref: "timeout", version: "baseline", mode: "enforce" }]),
    };
    const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
    Object.assign(process.env, environment);
    let business;
    try {
        business = createBusinessAdmin(config, management.origin, undefined, undefined, token, undefined, undefined, 2, readTimeoutMs);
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
    return { business, token, admin: admin.origin, ingress: ingress.origin, operator };
}

async function prepare(t: test.TestContext) {
    const server = await localCaseDatabase(), db = new Database(server.config, "public");
    const cleanups: (() => Promise<void>)[] = [];
    t.after(async () => {
        try {
            for (const close of cleanups.reverse()) await close();
        } finally {
            try { await db.close(); } finally { await server.close(); }
        }
    });
    await migrateCaseSchema(db);
    return { server, db, cleanups };
}

/** Same row shape as tests/bench-audit-records.local.ts: mixed sources and risk levels spread over 30 days. */
async function seedRecords(db: Database, count: number) {
    await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,labels,suggestion,content,scan_result,raw,account_id,tenant_id)
        SELECT 'r'||g,'d'||g,CASE WHEN g%10=0 THEN 'card_publication_review' ELSE 'chat_detection' END,now()-make_interval(secs=>(g*13)%2592000),
          CASE WHEN g%3=0 THEN 'R'||(1+g%4) WHEN g%3=1 THEN (ARRAY['high','medium','low','none'])[g%4+1] END,
          CASE WHEN g%5=0 THEN 'porn,abuse' END,'pass',repeat('内容',40),'{"Labels":[]}',
          jsonb_build_object('source',CASE WHEN g%3=0 THEN 'realtime_guardrail' WHEN g%7=0 THEN 'frozen_work_moderation' ELSE 'cloud_sync' END,
            'direction',CASE WHEN g%2=0 THEN 'input' ELSE 'output' END,'status','detected','model_id','m'||(g%3),'model_version','v1',
            'policy_ref','p'||(g%2),'policy_version','1','request_id','q'||g,'extra',repeat('x',400)),
          'a'||(g%500),'t'||(g%4)
        FROM generate_series(1,$1) g`, [count]);
    await db.query("ANALYZE");
}

async function dashboardRecords(app: { admin: string; operator: string }) {
    const started = Date.now();
    const response = await fetch(app.admin + records + "?page=1&page_size=20", { headers: { Authorization: "Bearer " + app.operator } });
    return { response, body: await response.json() as any, elapsed: Date.now() - started };
}

const timeoutMessage = "查询范围过大，请缩小时间范围或增加筛选条件后重试。";

function assertQueryTimeout({ response, body }: Awaited<ReturnType<typeof dashboardRecords>>) {
    assert.equal(response.status, 503);
    assert.equal(body.code, "query_timeout", JSON.stringify(body));
    assert.equal(body.message, timeoutMessage);
}

test("30-day dashboard detail returns 503 query_timeout over HTTP when the injected read timeout is exceeded", { timeout: 60000 }, async t => {
    const { server, db, cleanups } = await prepare(t);
    await seedRecords(db, 30000);
    // The admin transaction must have passed BEGIN and SET LOCALs, so the timeout comes from the detail read itself.
    const entered: boolean[] = [];
    const originalTransaction = Database.prototype.transaction;
    t.mock.method(Database.prototype, "transaction", function (this: Database, fn: (client: any) => Promise<unknown>, options?: any) {
        return originalTransaction.call(this, (client: any) => { entered.push(true); return fn(client); }, options);
    });

    // Positive control: the same data with the default 8 seconds is not limited.
    const normal = await startBusinessAdmin(server.config, 8000, cleanups);
    const ok = await dashboardRecords(normal);
    assert.equal(ok.response.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.data.total > 0);

    // 1 ms is below the configuration minimum (1000 ms) and is injected directly to make the read exceed it.
    const limited = await startBusinessAdmin(server.config, 1, cleanups);
    entered.length = 0;
    assertQueryTimeout(await dashboardRecords(limited));
    assert.ok(entered.length >= 1, "the timeout must occur after the read transaction started");

    // The cancelled statement leaves the pool usable and does not leak the setting to later work.
    const after = await limited.business.db.query<{ statement_timeout: string }>("SHOW statement_timeout");
    assert.equal(after.rows[0].statement_timeout, "0");
});

// 1,000,000 rows take about 80 seconds to generate; run with XYUNO_TEST_LARGE=1 (RECORDS overrides the row count).
// The 30-day account list is one aggregate statement over every record, so it exceeds the configured minimum of 1000 ms.
// dashboard/records reads the same 30 days in 1000-row cursor batches, each far below 1000 ms, so statement_timeout
// never fires for it (observed 200 after about 10 s); that elapsed time is logged here, not asserted.
test("30-day account list on 1,000,000 records returns query_timeout at the configured 1000 ms",
    { timeout: 600000, skip: process.env.XYUNO_TEST_LARGE === "1" ? false : "set XYUNO_TEST_LARGE=1 to generate 1,000,000 records" }, async t => {
    const { server, db, cleanups } = await prepare(t);
    const count = Number(process.env.RECORDS ?? 1000000);
    const seeding = Date.now();
    await seedRecords(db, count);
    console.log(`seeded ${count} records in ${Date.now() - seeding} ms`);
    const total = Number((await db.query("SELECT count(*) FROM business_archive.security_audit_records")).rows[0].count);
    assert.equal(total, count);

    const app = await startBusinessAdmin(server.config, 1000, cleanups);
    const started = Date.now();
    const response = await fetch(app.admin + "/admin/v1/product/security-audit/users?page=1&page_size=20", { headers: { Authorization: "Bearer " + app.operator } });
    const elapsed = Date.now() - started;
    const body = await response.json() as any;
    console.log(`account list over ${count} rows answered ${response.status} in ${elapsed} ms`);
    assert.equal(response.status, 503);
    assert.equal(body.code, "query_timeout", JSON.stringify(body));
    assert.equal(body.message, timeoutMessage);
    // The server cancels the statement at the limit, so the request does not run through the whole scan.
    assert.ok(elapsed < 10000, `returned after ${elapsed} ms`);

    const detail = await dashboardRecords(app);
    console.log(`dashboard records over ${count} rows answered ${detail.response.status} in ${detail.elapsed} ms (not asserted)`);
});

test("guardrail check transactions keep the default statement_timeout while admin reads use the configured one", { timeout: 30000 }, async t => {
    const { server, cleanups } = await prepare(t);
    const configured = 8000;
    const app = await startBusinessAdmin(server.config, configured, cleanups);

    // Reads statement_timeout inside every transaction just before it commits, tagged with the pool it ran on.
    const seen: { pool: "admin" | "guardrail"; timeout: string }[] = [];
    const originalTransaction = Database.prototype.transaction;
    t.mock.method(Database.prototype, "transaction", function (this: Database, fn: (client: any) => Promise<unknown>, options?: any) {
        const pool = this === app.business.db ? "admin" : "guardrail";
        return originalTransaction.call(this, async (client: any) => {
            const result = await fn(client);
            seen.push({ pool, timeout: (await client.query("SHOW statement_timeout")).rows[0].statement_timeout });
            return result;
        }, options);
    });

    assert.equal((await dashboardRecords(app)).response.status, 200);
    const adminReads = seen.filter(row => row.pool === "admin");
    assert.ok(adminReads.length >= 1, "dashboard records must use an admin transaction");
    assert.ok(adminReads.every(row => row.timeout === "8s"), JSON.stringify(adminReads));

    seen.length = 0;
    const response = await fetch(app.ingress + "/internal/v1/inference-moderation", {
        method: "POST",
        headers: { Authorization: "Bearer " + app.token, "Content-Type": "application/json" },
        body: JSON.stringify({
            tenant_id: "tenant-a", policy_ref: "timeout", channel: "conversation", scene: "private_chat", direction: "input",
            request_id: "timeout-1", operation_id: "timeout-1", account_id: "timeout-account", model_id: "fixture", model_version: "1",
            text: "synthetic timeout fixture", input_attribution: "current_user",
        }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.allowed, true);
    const guarded = seen.filter(row => row.pool === "guardrail");
    assert.ok(guarded.length >= 1, "guardrail check must run its transactions on the guardrail pool");
    // The check keeps the server default (0, unlimited) even though readTimeoutMs is configured for the admin reads.
    assert.deepEqual(guarded.map(row => row.timeout).filter(timeout => timeout !== "0"), [], JSON.stringify(seen));
    assert.deepEqual(seen.filter(row => row.pool === "admin" && row.timeout !== "0"), [], "no admin read timeout may reach the guardrail check");
});
