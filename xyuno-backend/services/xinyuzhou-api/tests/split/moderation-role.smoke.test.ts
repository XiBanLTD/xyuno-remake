import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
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
    return "http://127.0.0.1:" + address.port;
}

const identity = {
    operation_id: "role-1", request_id: "role-1", tenant_id: "tenant-a", account_id: "role-account", model_id: "fixture",
    model_version: "1", policy_ref: "role", direction: "input", input_attribution: "current_user",
};

// Task 11.3: the moderation role serves only the guardrail routes on its own pool, without timers or migrations.
test("moderation role serves the guardrail routes only, checks the schema without migrating and closes cleanly", { timeout: 60000 }, async t => {
    const postgres = temporaryPostgres();
    const db = new Database(postgres.config, "public");
    const detections: string[] = [];
    const detector = createServer((req, res) => {
        detections.push(req.url ?? "");
        res.end(JSON.stringify({ Code: 200, RequestId: "detected", Data: { Suggestion: "pass", RiskLevel: "R0", Labels: [] } }));
    });
    const saved = { ...process.env };
    t.after(async () => {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        await new Promise<void>(resolve => { detector.close(() => resolve()); detector.closeAllConnections(); });
        try { await db.close(); } finally { postgres.close(); }
    });
    const detectorOrigin = await listen(detector);
    Object.assign(process.env, {
        GUARDRAIL_ACTIVE_PROVIDER: "gateway", GUARDRAIL_GATEWAY_URL: detectorOrigin, GUARDRAIL_GATEWAY_TOKEN: "role-test-token",
        GUARDRAIL_POLICIES_JSON: JSON.stringify([{ ref: "role", version: "baseline", mode: "enforce" }]),
    });
    const token = randomUUID() + randomUUID();
    const config = {
        ...serviceConfig({ BUSINESS_ADMIN_DATABASE_URL: "postgres://unused", XINYUZHOU_LEGACY_MODE: "none" }, true),
        postgres: postgres.config, guardrailPoolMax: 2,
    } as any;
    const start = async () => {
        const server = createXinyuzhouServer({ role: "moderation", config, caseArchiveToken: token, drainTimeoutMs: 5000 });
        assert.ok(server.internal);
        const timers = t.mock.method(globalThis, "setInterval");
        const origin = { internal: await listen(server.internal), public: await listen(server) };
        assert.equal(timers.mock.callCount(), 0, "the moderation role must not start background timers");
        timers.mock.restore();
        return { server, ...origin };
    };
    const post = (origin: string, path: string, body: unknown, authorization = "Bearer " + token) => fetch(origin + path, {
        method: "POST", headers: { Authorization: authorization, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });

    // The role never migrates: an unmigrated database answers 503 and stays unmigrated.
    const unmigrated = await start();
    const refused = await post(unmigrated.internal, "/internal/v1/inference-moderation", { ...identity, text: "hello" });
    assert.equal(refused.status, 503);
    assert.equal((await fetch(unmigrated.public + "/readyz")).status, 503);
    assert.equal((await db.query("SELECT to_regclass('business_archive.migrations') AS found")).rows[0].found, null);
    await unmigrated.server.shutdown();

    await migrateCaseSchema(db);
    const { server, internal, public: entry } = await start();
    let closed = false;
    t.after(async () => { if (!closed) await server.shutdown(); });

    assert.equal((await fetch(entry + "/healthz")).status, 200);
    assert.equal((await fetch(entry + "/readyz")).status, 200);
    // The public entry owns no business path.
    assert.equal((await fetch(entry + "/admin/v1/product/accounts", { headers: { Authorization: "Bearer " + token } })).status, 404);

    const allowed = await post(internal, "/internal/v1/inference-moderation", { ...identity, text: "synthetic role fixture" });
    assert.equal(allowed.status, 200);
    const result = (await allowed.json() as { code: string; data: Record<string, unknown> });
    assert.equal(result.code, "ok");
    assert.equal(result.data.allowed, true);
    assert.equal(result.data.status, "completed");
    assert.equal(detections.length, 1);
    assert.equal((await post(internal, "/internal/v1/inference-moderation", { ...identity, text: "x" }, "Bearer wrong")).status, 401);
    // Only the four guardrail routes exist on the internal listener.
    const unknown = await fetch(internal + "/internal/v1/case-archive/events", { method: "POST", headers: { Authorization: "Bearer " + token } });
    assert.equal(unknown.status, 404);
    assert.equal((await fetch(internal + "/internal/v1/taxonomy", { headers: { Authorization: "Bearer " + token } })).status, 404);

    // Shutdown drains both listeners and then closes the pool.
    closed = true;
    await server.shutdown();
    assert.equal(server.listening, false);
    assert.equal(server.internal!.listening, false);
    await assert.rejects(fetch(internal + "/internal/v1/inference-moderation"), /fetch failed/);
});
