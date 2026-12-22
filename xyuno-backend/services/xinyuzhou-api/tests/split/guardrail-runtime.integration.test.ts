import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { createGuardrailRuntime } from "../../src/runtime/guardrail-runtime.js";
import { ModerationMonitor } from "../../src/runtime/moderation-monitor.js";
import { temporaryPostgres } from "../helpers/postgres.mjs";

// Task 11.1: the guardrail wiring is created and closed on its own, without business-admin.
test("createGuardrailRuntime runs moderation on its own guardrail pool and closes independently", { timeout: 20000 }, async t => {
    const postgres = temporaryPostgres();
    const db = new Database(postgres.config, "public");
    const detector = createServer((req, res) => {
        res.end(JSON.stringify({ Code: 200, RequestId: "detected", Data: { Suggestion: "pass", RiskLevel: "R0", Labels: [] } }));
    });
    await new Promise<void>(resolve => detector.listen(0, "127.0.0.1", resolve));
    const address = detector.address();
    assert.ok(address && typeof address === "object");
    let runtime: ReturnType<typeof createGuardrailRuntime> | undefined;
    let runtimeClosed = false;
    t.after(async () => {
        try {
            if (!runtimeClosed) await runtime?.close();
            await new Promise<void>(resolve => { detector.close(() => resolve()); detector.closeAllConnections(); });
        } finally {
            try { await db.close(); } finally { postgres.close(); }
        }
    });
    await migrateCaseSchema(db);

    const monitor = new ModerationMonitor(db, "audit:runtime-test");
    runtime = createGuardrailRuntime({
        postgres: postgres.config, poolMax: 2, node: "audit:runtime-test", monitor,
        env: {
            GUARDRAIL_ACTIVE_PROVIDER: "gateway",
            GUARDRAIL_GATEWAY_URL: "http://127.0.0.1:" + address.port,
            GUARDRAIL_GATEWAY_TOKEN: "runtime-test-token",
            GUARDRAIL_POLICIES_JSON: JSON.stringify([{ ref: "runtime", version: "baseline", mode: "enforce" }]),
        },
    });
    assert.notEqual(runtime.guardDb, db);
    assert.equal(runtime.guardDb.pool.options.max, 2);
    assert.equal(await runtime.health(), true);

    const originalQuery = Database.prototype.query;
    const originalTransaction = Database.prototype.transaction;
    const pools = new Set<Database>();
    const requests = (self: Database, sql: string) => { if (/moderation_requests/.test(sql)) pools.add(self); };
    t.mock.method(Database.prototype, "query", function (this: Database, sql: string, args?: unknown[]) {
        requests(this, sql);
        return originalQuery.call(this, sql, args);
    });
    t.mock.method(Database.prototype, "transaction", function (this: Database, fn: (client: any) => Promise<unknown>, options?: any) {
        const self = this;
        return originalTransaction.call(this, (client: any) => fn(new Proxy(client, {
            get(target, property) {
                if (property === "query") return (sql: string, ...rest: unknown[]) => { requests(self, sql); return target.query(sql, ...rest); };
                const value = Reflect.get(target, property);
                return typeof value === "function" ? value.bind(target) : value;
            },
        })), options);
    });
    const result = await runtime.moderation.check({
        tenant_id: "tenant-a", policy_ref: "runtime", channel: "conversation", scene: "private_chat", direction: "input",
        request_id: "runtime-1", operation_id: "runtime-1", account_id: "runtime-account", model_id: "fixture", model_version: "1",
        input_attribution: "current_user", text: "synthetic runtime fixture",
    });
    t.mock.restoreAll();
    assert.equal(result.allowed, true);
    assert.deepEqual([...pools], [runtime.guardDb], "moderation requests must be stored through the guardrail pool only");

    // The monitor receives the guardrail pool's acquisition waits and publishes them under "<node>:guardrail".
    await monitor.flush();
    const guard = (await db.query<{ metrics: { pool_acquisitions: number } }>(
        "SELECT metrics FROM business_archive.moderation_monitor_nodes WHERE node_id='audit:runtime-test:guardrail'")).rows[0];
    assert.ok(guard && guard.metrics.pool_acquisitions > 0);

    runtimeClosed = true;
    await runtime.close();
    await assert.rejects(runtime.guardDb.query("SELECT 1"));
    assert.equal(await db.ping(), true, "closing the guardrail runtime must not close the caller's pool");
});
