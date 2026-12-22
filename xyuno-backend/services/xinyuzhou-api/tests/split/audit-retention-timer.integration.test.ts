import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { PgRetentionStore } from "../../src/data/security-audit/retention-store.js";
import { createBusinessAdmin } from "../../src/runtime/business-admin.js";
import { localCaseDatabase } from "../helpers/case-split-postgres.js";
// Task 10.3: business-admin runs the retention job on its own hourly timer, never re-entrantly, after ensureReady().
const retention = (intervalMs?: number) => ({ auditDays: 30, moderationRequestDays: 3, intervalMs });
async function start(t: TestContext, options: Parameters<typeof createBusinessAdmin>[10]) {
    const server = await localCaseDatabase(), db = new Database(server.config, "public");
    let business: ReturnType<typeof createBusinessAdmin> | undefined;
    let closing: Promise<unknown> | undefined;
    t.after(async () => {
        t.mock.restoreAll();
        try {
            await (closing ?? business?.close());
        } finally {
            try { await db.close(); } finally { await server.close(); }
        }
    });
    await migrateCaseSchema(db);
    business = createBusinessAdmin(server.config, "http://127.0.0.1:1", undefined, undefined, undefined,
        undefined, undefined, 2, undefined, undefined, options);
    await business.ready;
    return { db, business, close: () => closing ??= business!.close() };
}
const insertRecord = (db: Database, id: string, time: string) => db.query(
    `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,tenant_id,account_id)
     VALUES($1,$1,'query_security_check_pro',$2,'{}','tenant-a','account-a')`, [id, time]);
const recordIds = async (db: Database) => (await db.query<{ id: string }>(
    "SELECT id FROM business_archive.security_audit_records ORDER BY id")).rows.map(row => row.id);
async function waitFor(condition: () => Promise<boolean> | boolean, milliseconds: number) {
    const deadline = Date.now() + milliseconds;
    while (Date.now() < deadline) {
        if (await condition()) return true;
        await delay(50);
    }
    return condition();
}
test("the retention timer defaults to one hour", { timeout: 30000 }, async t => {
    const intervals: unknown[] = [];
    const originalSetInterval = globalThis.setInterval;
    t.mock.method(globalThis, "setInterval", ((handler: () => void, delay?: number, ...rest: unknown[]) => {
        intervals.push(delay);
        return (originalSetInterval as Function)(handler, delay, ...rest);
    }) as typeof setInterval);
    await start(t, { auditDays: 30, moderationRequestDays: 3 });
    // Without case archive, only the retention timer runs hourly.
    assert.equal(intervals.filter(value => value === 3_600_000).length, 1);
});
test("each run deletes expired audit records, keeps recent ones and logs the run", { timeout: 30000 }, async t => {
    const { db } = await start(t, retention(200));
    const logged: Record<string, any>[] = [];
    const originalLog = console.log;
    t.mock.method(console, "log", (...args: unknown[]) => {
        try { logged.push(JSON.parse(String(args[0]))); } catch { originalLog(...args); }
    });
    await insertRecord(db, "expired", new Date(Date.now() - 40 * 86400000).toISOString());
    await insertRecord(db, "recent", new Date(Date.now() - 5 * 86400000).toISOString());
    assert.equal(await waitFor(async () => (await recordIds(db)).join() === "recent", 5000), true);
    const run = logged.find(entry => entry.event === "audit_retention" && entry.deleted.audit_records === 1);
    assert.ok(run, "the run must be logged with the deleted counts");
});
test("a running job is not re-entered and close waits for it before the pools are closed", { timeout: 30000 }, async t => {
    const { business, close } = await start(t, retention(50));
    const original = PgRetentionStore.prototype.deleteModerationRequests;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const events: string[] = [];
    let calls = 0, running = 0, concurrent = 0;
    t.mock.method(PgRetentionStore.prototype, "deleteModerationRequests", async function (this: PgRetentionStore, ...args: [Date, number]) {
        calls++; concurrent = Math.max(concurrent, ++running);
        await gate;
        try { return await original.apply(this, args); }
        finally { running--; events.push("run-finished"); }
    });
    const originalClose = Database.prototype.close;
    t.mock.method(Database.prototype, "close", function (this: Database) {
        events.push(this === business.db ? "admin-closed" : "guardrail-closed");
        return originalClose.call(this);
    });
    assert.equal(await waitFor(() => calls === 1, 3000), true);
    // Many timer periods pass while the run is blocked.
    await delay(500);
    assert.equal(calls, 1, "the timer must not start a second run");
    assert.equal(concurrent, 1);
    const closing = close();
    await delay(300);
    assert.deepEqual(events, [], "pools must stay open while a run is in flight");
    release();
    await closing;
    assert.deepEqual(events, ["run-finished", "guardrail-closed", "admin-closed"]);
    assert.equal(calls, 1, "no run starts after close");
});
test("a failing run is logged as audit_retention and the next trigger runs again", { timeout: 30000 }, async t => {
    const { db } = await start(t, retention(200));
    const original = PgRetentionStore.prototype.deleteModerationRequests;
    let failures = 0;
    t.mock.method(PgRetentionStore.prototype, "deleteModerationRequests", async function (this: PgRetentionStore, ...args: [Date, number]) {
        if (failures < 1) { failures++; throw new Error("retention store failure"); }
        return original.apply(this, args);
    });
    const logged: Record<string, any>[] = [];
    const originalError = console.error;
    t.mock.method(console, "error", (...args: unknown[]) => {
        try { logged.push(JSON.parse(String(args[0]))); } catch { originalError(...args); }
    });
    await insertRecord(db, "expired-after-failure", new Date(Date.now() - 40 * 86400000).toISOString());
    assert.equal(await waitFor(async () => (await recordIds(db)).length === 0, 5000), true, "the next run must delete the record");
    const failure = logged.find(entry => entry.event === "background_failure" && entry.task === "audit_retention");
    assert.ok(failure, "the failed run must be logged as audit_retention");
    assert.equal(failure.service, "business-admin-server");
});
