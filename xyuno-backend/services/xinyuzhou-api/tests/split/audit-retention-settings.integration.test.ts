import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer, type Server } from "node:http";
import test, { type TestContext } from "node:test";
import { BusinessError as HttpError } from "../../src/api/errors.js";
import { createHttpApp } from "../../src/api/http-app.js";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { createBusinessAdmin } from "../../src/runtime/business-admin.js";
import { serviceConfig } from "../../src/runtime/config.js";
import { localCaseDatabase } from "../helpers/case-split-postgres.js";
// Task 16.7: retention settings through the Business_Admin HTTP interface.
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
const roles: Record<string, string> = { "root-token": "superadmin", "staff-token": "admin" };
const settingsPath = "/admin/v1/product/security-audit/settings";
async function fixture(t: TestContext) {
    const server = await localCaseDatabase(), db = new Database(server.config, "public");
    const cleanups: (() => Promise<unknown>)[] = [() => db.close(), () => server.close()];
    t.after(async () => {
        t.mock.restoreAll();
        for (const close of cleanups.slice().reverse()) await close();
    });
    await migrateCaseSchema(db);
    const management = await listen(createServer((req, res) => {
        const token = String(req.headers.authorization ?? "").replace("Bearer ", "");
        res.writeHead(roles[token] ? 200 : 401, { "Content-Type": "application/json" });
        res.end(JSON.stringify(roles[token] ? { principal: { id: token.replace("-token", "-id"), role: roles[token] } } : {}));
    }));
    cleanups.push(management.close);
    /** Starts one Business_Admin runtime over the shared database; several may run one after another. */
    const start = async (retention: Parameters<typeof createBusinessAdmin>[10], environment: Record<string, string> = {}) => {
        const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
        Object.assign(process.env, environment);
        const business = createBusinessAdmin(server.config, management.origin, undefined, undefined, undefined,
            undefined, undefined, 2, undefined, undefined, retention);
        const http = await listen(createServer(createHttpApp(business, error => error instanceof HttpError ? error : undefined, "business-admin")));
        let closed = false;
        const close = async () => {
            if (closed) return;
            closed = true;
            await http.close();
            await business.close();
            for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
        };
        cleanups.push(close);
        await business.ready;
        const call = async (method: string, path: string, token: string, body?: unknown) => {
            const response = await fetch(http.origin + path, {
                method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            return { status: response.status, body: await response.json() as any };
        };
        return { business, call, close };
    };
    // The hourly retention timer is driven by hand: the test decides when a run starts.
    const retentionTicks: (() => void)[] = [];
    const originalSetInterval = globalThis.setInterval;
    t.mock.method(globalThis, "setInterval", ((handler: () => void, ms?: number, ...rest: unknown[]) => {
        if (ms === 3_600_000) retentionTicks.push(handler);
        return (originalSetInterval as Function)(handler, ms, ...rest);
    }) as typeof setInterval);
    const logged: Record<string, any>[] = [];
    const originalLog = console.log;
    t.mock.method(console, "log", (...args: unknown[]) => {
        try { logged.push(JSON.parse(String(args[0]))); } catch { originalLog(...args); }
    });
    return { db, start, logged, retentionTicks };
}
const revisions = (db: Database) => db.query(
    "SELECT revision,audit_days,moderation_request_days,previous_audit_days,previous_moderation_request_days,actor_id FROM business_archive.security_audit_retention_revisions ORDER BY revision");
test("first read initializes from the environment defaults and GET returns retention", { timeout: 30000 }, async t => {
    const { db, start } = await fixture(t);
    const configured = serviceConfig({ BUSINESS_ADMIN_DATABASE_URL: "postgres://unused", AUDIT_RETENTION_DAYS: "90", MODERATION_REQUEST_RETENTION_DAYS: "5" }, true).retention;
    const { call } = await start(configured);
    assert.equal((await db.query("SELECT 1 FROM business_archive.security_audit_retention_revisions")).rowCount, 0, "nothing is written before the first read");
    const first = await call("GET", settingsPath, "root-token");
    assert.equal(first.status, 200);
    const { updated_at, ...retention } = first.body.data.retention;
    assert.deepEqual(retention, { audit_days: 90, moderation_request_days: 5, revision: 0, updated_by: "system:initial" });
    assert.ok(updated_at);
    assert.deepEqual((await revisions(db)).rows, [{ revision: 0, audit_days: 90, moderation_request_days: 5, previous_audit_days: null, previous_moderation_request_days: null, actor_id: "system:initial" }]);
    assert.deepEqual((await call("GET", settingsPath, "root-token")).body.data.retention.revision, 0);
    assert.equal((await revisions(db)).rowCount, 1, "initialization writes once");
});
test("after initialization the stored values win and a differing environment variable is logged once per variable", { timeout: 30000 }, async t => {
    const { db, start, logged } = await fixture(t);
    const first = await start({ auditDays: 90, moderationRequestDays: 5 });
    await first.call("GET", settingsPath, "root-token");
    await first.close();
    const second = await start({ auditDays: 30, moderationRequestDays: 2 }, { AUDIT_RETENTION_DAYS: "30", MODERATION_REQUEST_RETENTION_DAYS: "5" });
    for (let i = 0; i < 2; i++) {
        const { body } = await second.call("GET", settingsPath, "root-token");
        assert.equal(body.data.retention.audit_days, 90);
        assert.equal(body.data.retention.moderation_request_days, 5);
    }
    assert.deepEqual(logged.filter(entry => entry.event === "audit_retention_env_ignored"),
        [{ event: "audit_retention_env_ignored", variable: "AUDIT_RETENTION_DAYS", env: "30", stored: 90 }],
        "only the differing variable is logged, once");
    assert.equal((await revisions(db)).rowCount, 1);
});
test("PATCH /settings/retention changes the stored values and GET reflects them", { timeout: 30000 }, async t => {
    const { db, start } = await fixture(t);
    const { call } = await start({ auditDays: 180, moderationRequestDays: 7 });
    const saved = await call("PATCH", settingsPath + "/retention", "root-token", { revision: 0, audit_days: 60, moderation_request_days: 2 });
    assert.equal(saved.status, 200);
    assert.deepEqual({ ...saved.body.data.retention, updated_at: undefined }, { audit_days: 60, moderation_request_days: 2, revision: 1, updated_by: "root-id", updated_at: undefined });
    assert.equal((await call("GET", settingsPath, "root-token")).body.data.retention.revision, 1);
    assert.deepEqual((await revisions(db)).rows[1], { revision: 1, audit_days: 60, moderation_request_days: 2, previous_audit_days: 180, previous_moderation_request_days: 7, actor_id: "root-id" });
    for (const [token, body, status, code] of [
        ["staff-token", { revision: 1, audit_days: 30, moderation_request_days: 2 }, 403, "permission_denied"],
        ["root-token", { revision: 1, audit_days: 0, moderation_request_days: 2 }, 400, "invalid_retention_days"],
        ["root-token", { revision: 1, audit_days: 3651, moderation_request_days: 2 }, 400, "invalid_retention_days"],
        ["root-token", { revision: 1, audit_days: 1.5, moderation_request_days: 2 }, 400, "invalid_retention_days"],
        ["root-token", { revision: 1, audit_days: "30", moderation_request_days: 2 }, 400, "invalid_retention_days"],
        ["root-token", { revision: 1, audit_days: 30 }, 400, "invalid_retention_days"],
        ["root-token", { revision: 0, audit_days: 30, moderation_request_days: 2 }, 409, "revision_conflict"],
        ["root-token", { revision: 1, audit_days: 30, moderation_request_days: 2, extra: 1 }, 400, "unknown_field"],
    ] as const) {
        const result = await call("PATCH", settingsPath + "/retention", token, body);
        assert.deepEqual([result.status, result.body.error?.code ?? result.body.code], [status, code], JSON.stringify(body));
    }
    assert.equal((await revisions(db)).rowCount, 2, "failed requests leave no record");
    assert.equal((await call("GET", settingsPath, "root-token")).body.data.retention.audit_days, 60);
});
const insertRecord = (db: Database, id: string, daysAgo: number) => db.query(
    `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,tenant_id,account_id)
     VALUES($1,$1,'query_security_check_pro',now() - make_interval(days => $2),'{}','tenant-a','account-a')`, [id, daysAgo]);
const recordIds = async (db: Database) => (await db.query<{ id: string }>("SELECT id FROM business_archive.security_audit_records ORDER BY id")).rows.map(row => row.id);
async function waitFor(condition: () => boolean, milliseconds: number) {
    const deadline = Date.now() + milliseconds;
    while (Date.now() < deadline) {
        if (condition()) return true;
        await delay(25);
    }
    return condition();
}
test("saving settings does not start a cleanup; the next run uses the new values", { timeout: 30000 }, async t => {
    const { db, start, logged, retentionTicks } = await fixture(t);
    const { call } = await start({ auditDays: 180, moderationRequestDays: 7 });
    assert.equal(retentionTicks.length, 1);
    await insertRecord(db, "old", 40);
    await insertRecord(db, "recent", 5);
    const runs = () => logged.filter(entry => entry.event === "audit_retention");
    retentionTicks[0]();
    assert.equal(await waitFor(() => runs().length === 1, 5000), true);
    assert.deepEqual([runs()[0].audit_days, runs()[0].moderation_request_days], [180, 7], "the first run uses the initialized values");
    assert.deepEqual(await recordIds(db), ["old", "recent"]);
    const saved = await call("PATCH", settingsPath + "/retention", "root-token", { revision: 0, audit_days: 30, moderation_request_days: 2 });
    assert.equal(saved.status, 200);
    await delay(300);
    assert.equal(runs().length, 1, "saving does not trigger a run");
    assert.deepEqual(await recordIds(db), ["old", "recent"], "saving deletes nothing");
    retentionTicks[0]();
    assert.equal(await waitFor(() => runs().length === 2, 5000), true);
    assert.deepEqual([runs()[1].audit_days, runs()[1].moderation_request_days], [30, 2]);
    assert.deepEqual(await recordIds(db), ["recent"]);
});
test("while the audit source is the local rehearsal database PATCH returns 409 and no cleanup is created", { timeout: 60000 }, async t => {
    // Registered first so the runtime closes before the rehearsal cluster stops.
    const { db, start, retentionTicks } = await fixture(t);
    const bin = process.env.XINYUZHOU_TEST_PG_BIN;
    assert.ok(bin, "XINYUZHOU_TEST_PG_BIN must name a local PostgreSQL bin directory");
    // The local audit database must be a Unix socket cluster under /private/tmp with a fixed database name.
    const root = mkdtempSync("/private/tmp/xyuno-admin-pg-");
    chmodSync(root, 0o700);
    const run = (name: string, args: string[]) => execFileSync(join(bin, name), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    mkdirSync(join(root, "data"));
    try {
        run("initdb", ["-D", join(root, "data"), "-A", "trust", "-U", "postgres", "--no-locale", "-E", "UTF8"]);
        run("pg_ctl", ["-D", join(root, "data"), "-l", join(root, "postgres.log"), "-o", `-h '' -k ${root} -p 5432 -c fsync=off`, "-w", "start"]);
    } catch (error) { rmSync(root, { recursive: true, force: true }); throw error; }
    t.after(() => {
        try { run("pg_ctl", ["-D", join(root, "data"), "-w", "-m", "immediate", "stop"]); } finally { rmSync(root, { recursive: true, force: true }); }
    });
    run("createdb", ["--host", root, "--username", "postgres", "xyuno_security_audit_local"]);
    const localUrl = `postgresql://postgres@localhost/xyuno_security_audit_local?host=${root}`;
    const local = new Database(localUrl, "public");
    try { await migrateCaseSchema(local); } finally { await local.close(); }
    const { call } = await start({ auditDays: 180, moderationRequestDays: 7 }, { SECURITY_AUDIT_LOCAL_DATABASE_URL: localUrl });
    assert.equal(retentionTicks.length, 0, "no cleanup timer on the rehearsal dataset");
    const shown = await call("GET", settingsPath, "root-token");
    assert.equal(shown.status, 200);
    assert.deepEqual([shown.body.data.retention.audit_days, shown.body.data.retention.revision], [180, 0]);
    const refused = await call("PATCH", settingsPath + "/retention", "root-token", { revision: 0, audit_days: 30, moderation_request_days: 2 });
    assert.deepEqual([refused.status, refused.body.error?.code ?? refused.body.code], [409, "local_audit_read_only"]);
    assert.deepEqual((await db.query("SELECT audit_days,revision FROM business_archive.security_audit_retention_settings")).rows, [{ audit_days: 180, revision: 0 }]);
});
