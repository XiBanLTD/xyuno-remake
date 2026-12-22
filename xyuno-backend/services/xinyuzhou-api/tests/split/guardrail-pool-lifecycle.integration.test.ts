import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { serviceConfig } from "../../src/runtime/config.js";
import { createXinyuzhouServer } from "../../src/runtime/server.js";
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

test("guardrail pool is probed by health, monitored by node suffix, and closed after in-flight checks finish", { timeout: 30000 }, async t => {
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
    const token = randomUUID(), detectorToken = randomUUID();
    // The gateway detector holds each check until the test releases it.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let received!: () => void;
    const detecting = new Promise<void>(resolve => { received = resolve; });
    const events: string[] = [];
    const detector = await listen(createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { data_id } = JSON.parse(Buffer.concat(chunks).toString());
        received();
        await gate;
        events.push("detector-released");
        res.end(JSON.stringify({ Code: 200, RequestId: "detected-" + data_id, Data: { Suggestion: "pass", RiskLevel: "R0", Labels: [] } }));
    }));
    cleanups.push(detector.close);
    const environment = {
        GUARDRAIL_ACTIVE_PROVIDER: "gateway",
        GUARDRAIL_GATEWAY_URL: detector.origin,
        GUARDRAIL_GATEWAY_TOKEN: detectorToken,
        GUARDRAIL_POLICIES_JSON: JSON.stringify([{ ref: "life", version: "baseline", mode: "enforce" }]),
    };
    const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
    Object.assign(process.env, environment);
    const config = { ...serviceConfig({ BUSINESS_ADMIN_DATABASE_URL: "postgres://unused", XINYUZHOU_LEGACY_MODE: "none" }, true),
        postgres: postgres.config, guardrailPoolMax: 2 } as any;
    let server: ReturnType<typeof createXinyuzhouServer>;
    try {
        server = createXinyuzhouServer({ role: "business-admin", config, caseArchiveToken: token, drainTimeoutMs: 5000 });
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
    cleanups.push(() => server.closeRuntime());
    const business = server.business as Extract<typeof server.business, { health: unknown }>;
    const ingress = await listen(server.internal!);
    await business.ready;

    // Health probes the guardrail pool as well as the admin pool.
    const probed: Database[] = [];
    const originalPing = Database.prototype.ping;
    t.mock.method(Database.prototype, "ping", function (this: Database, ...args: [number?]) {
        probed.push(this);
        return this === business.db ? originalPing.apply(this, args) : Promise.resolve(false);
    });
    assert.equal(await business.health(), false, "health must report unhealthy when the guardrail pool is unreachable");
    assert.ok(probed.some(database => database !== business.db), "health must ping the guardrail pool");
    t.mock.restoreAll();
    assert.equal(await business.health(), true);

    // Record when the guardrail pool is closed relative to the in-flight check.
    const originalClose = Database.prototype.close;
    t.mock.method(Database.prototype, "close", function (this: Database) {
        events.push(this === business.db ? "admin-closed" : "guardrail-closed");
        return originalClose.call(this);
    });
    const checking = fetch(ingress.origin + "/internal/v1/inference-moderation", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
            tenant_id: "tenant-a", policy_ref: "life", channel: "conversation", scene: "private_chat", direction: "input",
            request_id: "life-1", operation_id: "life-1", account_id: "life-account", model_id: "fixture", model_version: "1",
            text: "synthetic lifecycle fixture", input_attribution: "current_user",
        }),
    });
    await detecting;
    const closing = server.closeRuntime();
    await delay(300);
    assert.deepEqual(events, [], "pools must stay open while a guardrail check is in flight");
    release();
    const response = await checking;
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.allowed, true);
    await closing;
    assert.deepEqual(events, ["detector-released", "guardrail-closed", "admin-closed"]);
    t.mock.restoreAll();

    // The monitor published the guardrail pool's acquisition waits under "<node>:guardrail".
    const rows = (await db.query<{ node_id: string; metrics: { pool_acquisitions: number; pool_wait_p95_ms: number | null } }>(
        "SELECT node_id,metrics FROM business_archive.moderation_monitor_nodes ORDER BY node_id")).rows;
    const guard = rows.find(row => row.node_id.endsWith(":guardrail"));
    assert.ok(guard, "guardrail node row must exist");
    assert.ok(guard.metrics.pool_acquisitions > 0, "guardrail acquisitions must be counted");
    assert.notEqual(guard.metrics.pool_wait_p95_ms, null);
    const admin = rows.find(row => row.node_id === guard.node_id.slice(0, -":guardrail".length));
    assert.ok(admin, "admin node row must remain");
});
