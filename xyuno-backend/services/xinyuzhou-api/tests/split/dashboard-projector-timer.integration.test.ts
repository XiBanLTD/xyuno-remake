import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { PgDashboardIndexStore } from "../../src/data/security-audit/dashboard-index-store.js";
import { createBusinessAdmin } from "../../src/runtime/business-admin.js";
import { localCaseDatabase } from "../helpers/case-split-postgres.js";
// Task 7.5: business-admin runs the dashboard projector once a second, never re-entrantly, after ensureReady().
async function start(t: TestContext) {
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
    business = createBusinessAdmin(server.config, "http://127.0.0.1:1", undefined, undefined);
    await business.ready;
    return {
        db, business,
        close: () => closing ??= business!.close(),
    };
}
const insertRecord = (db: Database, id: string) => db.query(
    `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,tenant_id,account_id)
     VALUES($1,$1,'query_security_check_pro',now(),'{}','tenant-a','account-a')`, [id]);
const indexed = async (db: Database, id: string) => Number((await db.query<{ n: string }>(
    "SELECT count(*) n FROM business_archive.security_audit_dashboard_index WHERE record_id=$1", [id])).rows[0]!.n) === 1;
async function waitFor(condition: () => Promise<boolean> | boolean, milliseconds: number) {
    const deadline = Date.now() + milliseconds;
    while (Date.now() < deadline) {
        if (await condition()) return true;
        await delay(50);
    }
    return condition();
}
test("a new audit record reaches the dashboard index within 2 seconds", { timeout: 30000 }, async t => {
    const { db } = await start(t);
    await insertRecord(db, "timer-record");
    assert.equal(await waitFor(() => indexed(db, "timer-record"), 2000), true);
});
test("close waits for the in-flight tick before the pools are closed", { timeout: 30000 }, async t => {
    const { db, business, close } = await start(t);
    const original = PgDashboardIndexStore.prototype.projectBatch;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const events: string[] = [];
    let calls = 0, running = 0, concurrent = 0;
    let entered!: () => void;
    const inFlight = new Promise<void>(resolve => { entered = resolve; });
    t.mock.method(PgDashboardIndexStore.prototype, "projectBatch", async function (this: PgDashboardIndexStore, ...args: [number]) {
        calls++; concurrent = Math.max(concurrent, ++running);
        entered();
        await gate;
        try { return await original.apply(this, args); }
        finally { running--; events.push("tick-finished"); }
    });
    const originalClose = Database.prototype.close;
    t.mock.method(Database.prototype, "close", function (this: Database) {
        events.push(this === business.db ? "admin-closed" : "guardrail-closed");
        return originalClose.call(this);
    });
    await insertRecord(db, "in-flight-record");
    await inFlight;
    // Several timer periods pass while the first tick is still blocked: no second tick starts.
    await delay(2500);
    assert.equal(calls, 1, "the timer must not re-enter a running tick");
    assert.equal(concurrent, 1);
    const closing = close();
    await delay(300);
    assert.deepEqual(events, [], "pools must stay open while a tick is in flight");
    release();
    await closing;
    assert.deepEqual(events, ["tick-finished", "guardrail-closed", "admin-closed"]);
    assert.equal(calls, 1, "no tick starts after close");
});
test("a failing tick is logged as dashboard_projection and the next trigger continues", { timeout: 30000 }, async t => {
    const { db } = await start(t);
    const original = PgDashboardIndexStore.prototype.projectBatch;
    let failures = 0;
    t.mock.method(PgDashboardIndexStore.prototype, "projectBatch", async function (this: PgDashboardIndexStore, ...args: [number]) {
        if (failures < 2) { failures++; throw new Error("projection store failure"); }
        return original.apply(this, args);
    });
    const logged: Record<string, any>[] = [];
    const originalError = console.error;
    t.mock.method(console, "error", (...args: unknown[]) => {
        try { logged.push(JSON.parse(String(args[0]))); } catch { originalError(...args); }
    });
    await insertRecord(db, "retry-record");
    assert.equal(await waitFor(() => indexed(db, "retry-record"), 6000), true, "the record must be projected after the failures");
    const projection = logged.filter(entry => entry.event === "background_failure" && entry.task === "dashboard_projection");
    assert.equal(projection.length, 2);
    assert.equal(projection[0]!.service, "business-admin-server");
});
