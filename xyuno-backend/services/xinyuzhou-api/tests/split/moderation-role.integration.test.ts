import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { ModelAdmission } from "../../src/business/inference/model-admission.js";
import { moderatedInference } from "../../src/runtime/inference-moderation.js";
import { serviceConfig } from "../../src/runtime/config.js";
import { createXinyuzhouServer } from "../../src/runtime/server.js";
import { temporaryPostgres } from "../helpers/postgres.mjs";
const rounds = 10;
async function listen(server: Server) {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return "http://127.0.0.1:" + address.port;
}
const identity = (operation: string) => ({
    operation_id: operation, request_id: "req-" + operation, tenant_id: "tenant-a", account_id: "role-account", model_id: "fixture",
    model_version: "1", policy_ref: "role", direction: "output", input_attribution: "model_output",
});
type Reply = { code: string; data: { allowed: boolean; status: string; operation_id: string; direction: string } };
// Task 11.4: two independent moderation role instances on one database. Each owns its own Guardrail_Pool, so
// cross-instance behaviour rests on the shared claim row in business_archive.moderation_requests.
test("two moderation role instances serve only the guardrail routes, share one detection per operation_id and survive each other's shutdown", { timeout: 180000 }, async t => {
    const postgres = temporaryPostgres();
    const db = new Database(postgres.config, "public");
    let detections = 0;
    // Opened by the request that lost the claim, or after 3 seconds so a broken claim fails the assertions instead of hanging.
    let gate = Promise.resolve();
    let hold = false;
    const detector = createServer(async (req, res) => {
        req.resume();
        detections++;
        if (hold) await gate;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ Code: 200, RequestId: "detected-" + detections, Data: { Suggestion: "pass", RiskLevel: "R0", Labels: [] } }));
    });
    const saved = { ...process.env };
    t.after(async () => {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        await new Promise<void>(resolve => { detector.close(() => resolve()); detector.closeAllConnections(); });
        try { await db.close(); } finally { postgres.close(); }
    });
    t.mock.method(console, "warn", () => undefined); // guardrail.request_reclaimed and client peer log lines
    Object.assign(process.env, {
        GUARDRAIL_ACTIVE_PROVIDER: "gateway", GUARDRAIL_GATEWAY_URL: await listen(detector), GUARDRAIL_GATEWAY_TOKEN: "role-test-token",
        GUARDRAIL_POLICIES_JSON: JSON.stringify([{ ref: "role", version: "baseline", mode: "enforce" }]),
    });
    const token = randomUUID() + randomUUID();
    const config = {
        ...serviceConfig({ BUSINESS_ADMIN_DATABASE_URL: "postgres://unused", XINYUZHOU_LEGACY_MODE: "none" }, true),
        postgres: postgres.config, guardrailPoolMax: 2,
    } as any;
    await migrateCaseSchema(db);
    const timers = t.mock.method(globalThis, "setInterval");
    const instances = await Promise.all([0, 1].map(async () => {
        const server = createXinyuzhouServer({ role: "moderation", config, caseArchiveToken: token, drainTimeoutMs: 5000 });
        assert.ok(server.internal);
        return { server, internal: await listen(server.internal), public: await listen(server), closed: false };
    }));
    assert.equal(timers.mock.callCount(), 0, "the moderation role must not start background timers");
    timers.mock.restore();
    const stop = async (instance: (typeof instances)[number]) => {
        if (instance.closed) return;
        instance.closed = true;
        await instance.server.shutdown();
    };
    t.after(async () => { await Promise.all(instances.map(stop)); });
    const [a, b] = instances;
    assert.notEqual(a.internal, b.internal);
    const request = (origin: string, path: string, init: { method?: string; body?: unknown } = {}) => fetch(origin + path, {
        method: init.method ?? "GET",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const check = async (origin: string, operation: string) => {
        const response = await request(origin, "/internal/v1/inference-moderation", { method: "POST", body: { ...identity(operation), text: "synthetic " + operation } });
        assert.equal(response.status, 200, operation);
        return (await response.json() as Reply).data;
    };
    const count = async (sql: string, ...params: unknown[]) => (await db.query<{ n: number }>(sql, params)).rows[0].n;
    // Each instance exposes the four guardrail routes and nothing else.
    for (const [name, instance] of [["A", a], ["B", b]] as const) {
        const origin = instance.internal;
        assert.equal((await fetch(instance.public + "/readyz")).status, 200, name);
        const policy = await request(origin, "/internal/v1/guardrail-policies/role");
        assert.equal(policy.status, 200, name);
        assert.deepEqual((await policy.json() as { data: unknown }).data, { ref: "role", exists: true, mode: "enforce" });
        const unavailable = await request(origin, "/internal/v1/inference-moderation/unavailable", { method: "POST", body: {
            ...identity("unavailable-" + name), failure_reason: "moderation_peer_unavailable", occurred_at: new Date().toISOString() } });
        assert.equal(unavailable.status, 204, name);
        const blocked = await request(origin, "/internal/v1/inference-moderation/blocked", { method: "POST", body: {
            ...identity("blocked-" + name), failure_reason: "moderation_blocked", occurred_at: new Date().toISOString() } });
        assert.equal(blocked.status, 204, name);
        assert.equal((await check(origin, "routes-" + name)).status, "completed", name);
        assert.equal((await fetch(origin + "/internal/v1/inference-moderation", { method: "POST", headers: { Authorization: "Bearer wrong" } })).status, 401, name);
        for (const path of ["/internal/v1/case-archive/events", "/internal/v1/taxonomy", "/internal/v1/inference-moderation/other", "/admin/v1/product/accounts", "/api/v1/ws"])
            for (const method of ["GET", "POST"])
                assert.equal((await request(origin, path, { method })).status, 404, name + " " + method + " " + path);
        assert.equal((await request(origin, "/internal/v1/inference-moderation")).status, 404, name + " GET check");
        assert.equal((await request(instance.public, "/admin/v1/product/accounts")).status, 404, name);
        assert.equal((await request(instance.public, "/internal/v1/inference-moderation", { method: "POST", body: identity("public") })).status, 404, name);
    }
    assert.equal(await count("SELECT count(*)::int n FROM business_archive.security_audit_records WHERE data_id IN ('unavailable-A','unavailable-B')"), 2);
    // The same operation_id reaches both instances at once while the detector is slow: one detector call, one completed, one pending.
    hold = true;
    for (let round = 0; round < rounds; round++) {
        const operation = "op-role-" + round;
        detections = 0;
        const timer = { id: undefined as NodeJS.Timeout | undefined };
        let release: () => void = () => undefined;
        gate = new Promise<void>(resolve => { release = resolve; timer.id = setTimeout(resolve, 3000); });
        const results = await Promise.all(instances.map(async instance => {
            const result = await check(instance.internal, operation);
            // The request that lost the claim answers "pending" while the claimer is still in the detector; that lets it go.
            if (result.status === "pending") release();
            return result;
        }));
        clearTimeout(timer.id);
        assert.equal(detections, 1, "round " + round);
        assert.deepEqual(results.map(r => r.status).sort(), ["completed", "pending"], "round " + round);
        assert.equal(results.find(r => r.status === "pending")!.allowed, false, "round " + round);
        assert.equal(results.find(r => r.status === "completed")!.allowed, true, "round " + round);
        for (const result of results) assert.deepEqual([result.operation_id, result.direction], [operation, "output"], "round " + round);
        assert.equal(await count("SELECT count(*)::int n FROM business_archive.security_audit_records WHERE data_id=$1", operation), 1, "round " + round);
        // Once finished, either instance answers from the record without calling the detector again.
        for (const instance of [a, b]) assert.equal((await check(instance.internal, operation)).status, "completed", "round " + round);
        assert.equal(detections, 1, "round " + round);
    }
    hold = false;
    // Stopping instance A leaves B processing: A refuses connections while B keeps its own pool and listeners.
    await stop(a);
    assert.equal(a.server.listening, false);
    assert.equal(a.server.internal!.listening, false);
    await assert.rejects(fetch(a.internal + "/internal/v1/guardrail-policies/role"), /fetch failed/);
    assert.equal((await fetch(b.public + "/readyz")).status, 200);
    detections = 0;
    const direct = await check(b.internal, "after-stop-direct");
    assert.deepEqual([direct.status, direct.allowed], ["completed", true]);
    assert.equal(detections, 1);
    // The client side (task 11.5): a refused connection on A retries once on B with the same operation_id.
    const admission = new ModelAdmission(async () => ({
        tenant_id: "tenant-a",
        models: [{ id: "fixture", version: 1, guardrail_policy_ref: "role", provider_id: "p", upstream_model: "fixture", permissions: [] }],
    }));
    let generated = 0;
    const source = { budget: async () => ({}), cancel: async () => {}, generate: async () => { generated++; return { text: "safe reply" }; } } as any;
    const client = moderatedInference(source, admission, { origin: a.internal, token }, "direct", undefined, { origins: [a.internal, b.internal], retry: true });
    detections = 0;
    const result = await client.generate({ id: "role-account", tenant_id: "tenant-a" } as any,
        { model: "fixture", messages: [{ role: "user", content: "hello from the client" }] },
        { requestId: "failover-1", configuration: "c", signal: new AbortController().signal } as any);
    assert.equal(result.text, "safe reply");
    assert.equal(generated, 1);
    assert.equal(detections, 2, "input and output were each detected once by B");
    assert.equal(await count("SELECT count(*)::int n FROM business_archive.security_audit_records WHERE data_id LIKE 'failover-1:%'"), 2);
    // Without the retry switch the same turn is denied, so the success above comes from the switch to B.
    const strict = moderatedInference(source, admission, { origin: a.internal, token }, "direct", undefined, { origins: [a.internal, b.internal], retry: false });
    await assert.rejects(strict.generate({ id: "role-account", tenant_id: "tenant-a" } as any,
        { model: "fixture", messages: [{ role: "user", content: "hello from the client" }] },
        { requestId: "failover-2", configuration: "c", signal: new AbortController().signal } as any), /内容安全检查未通过/);
    assert.equal(generated, 1);
    await stop(b);
});
