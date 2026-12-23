import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { PgDashboardRollupStore } from "../../src/data/security-audit/dashboard-rollup-store.js";
import { DashboardActivity } from "../../src/business/security-audit/dashboard-activity.js";
import { ROLLUP_BUSY_BUDGET_MS, ROLLUP_IDLE_BUDGET_MS, rollupBudgetMs } from "../../src/business/security-audit/dashboard-rollup.js";
import { createBusinessAdmin } from "../../src/runtime/business-admin.js";
import { localCaseDatabase } from "../helpers/case-split-postgres.js";
// Task 21.3: business-admin rebuilds the hourly pre-aggregation after each projector trigger, never re-entrantly, and close waits for it.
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
    return { db, business, close: () => closing ??= business!.close() };
}
/** A record three hours ago: its hour has ended long enough to be built. */
const insertOldRecord = (db: Database, id: string) => db.query(
    `INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,raw,tenant_id,account_id)
     VALUES($1,$1,'query_security_check_pro',now()-interval '3 hours','{}','tenant-a','account-a')`, [id]);
const built = async (db: Database) => Number((await db.query<{ n: string }>(
    "SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_hours")).rows[0]!.n) === 1;
async function waitFor(condition: () => Promise<boolean> | boolean, milliseconds: number) {
    const deadline = Date.now() + milliseconds;
    while (Date.now() < deadline) {
        if (await condition()) return true;
        await delay(50);
    }
    return condition();
}
test("the rollup budget is ten seconds while the dashboard is idle and one second otherwise", async () => {
    let now = 1_000_000;
    const activity = new DashboardActivity(() => now);
    assert.equal(rollupBudgetMs(activity, 60), ROLLUP_BUSY_BUDGET_MS, "a fresh process counts as just used");
    now += 61_000;
    assert.equal(rollupBudgetMs(activity, 60), ROLLUP_IDLE_BUDGET_MS);
    let release!: () => void;
    const open = activity.track(() => new Promise<void>(resolve => { release = resolve; }));
    assert.equal(rollupBudgetMs(activity, 60), ROLLUP_BUSY_BUDGET_MS, "a request in flight");
    release();
    await open;
    assert.equal(rollupBudgetMs(activity, 60), ROLLUP_BUSY_BUDGET_MS, "a request just ended");
    assert.equal(ROLLUP_BUSY_BUDGET_MS, 1000);
    assert.equal(ROLLUP_IDLE_BUDGET_MS, 10000);
});
test("an hour of an old audit record is projected and then rebuilt by the timer", { timeout: 30000 }, async t => {
    const { db } = await start(t);
    await insertOldRecord(db, "rollup-timer-record");
    assert.equal(await waitFor(() => built(db), 5000), true);
    const dirty = Number((await db.query<{ n: string }>("SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup_dirty")).rows[0]!.n);
    assert.equal(dirty, 0);
    const rows = Number((await db.query<{ n: string }>("SELECT count(*) n FROM business_archive.security_audit_dashboard_rollup")).rows[0]!.n);
    assert.ok(rows > 0);
});
test("close waits for the rollup that is in flight, and no second run starts meanwhile", { timeout: 30000 }, async t => {
    const { db, business, close } = await start(t);
    const original = PgDashboardRollupStore.prototype.buildNext;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const events: string[] = [];
    let calls = 0;
    let entered!: () => void;
    const inFlight = new Promise<void>(resolve => { entered = resolve; });
    t.mock.method(PgDashboardRollupStore.prototype, "buildNext", async function (this: PgDashboardRollupStore, ...args: [Date]) {
        calls++;
        entered();
        await gate;
        try { return await original.apply(this, args); }
        finally { events.push("rollup-finished"); }
    });
    const originalClose = Database.prototype.close;
    t.mock.method(Database.prototype, "close", function (this: Database) {
        events.push(this === business.db ? "admin-closed" : "guardrail-closed");
        return originalClose.call(this);
    });
    await insertOldRecord(db, "rollup-inflight-record");
    await inFlight;
    await delay(2500);
    assert.equal(calls, 1, "the timer must not re-enter a running trigger");
    const closing = close();
    await delay(300);
    assert.deepEqual(events, [], "pools must stay open while the rollup is in flight");
    release();
    await closing;
    assert.deepEqual(events.slice(0, 2), ["rollup-finished", "guardrail-closed"]);
    assert.equal(events.at(-1), "admin-closed");
});
test("a failing rollup is logged as dashboard_rollup, the projection is not affected and the next trigger rebuilds the hour", { timeout: 30000 }, async t => {
    const { db } = await start(t);
    const original = PgDashboardRollupStore.prototype.buildNext;
    let failures = 0;
    t.mock.method(PgDashboardRollupStore.prototype, "buildNext", async function (this: PgDashboardRollupStore, ...args: [Date]) {
        if (failures < 2) { failures++; throw new Error("rollup store failure"); }
        return original.apply(this, args);
    });
    const logged: Record<string, any>[] = [];
    const originalError = console.error;
    t.mock.method(console, "error", (...args: unknown[]) => {
        try { logged.push(JSON.parse(String(args[0]))); } catch { originalError(...args); }
    });
    await insertOldRecord(db, "rollup-retry-record");
    assert.equal(await waitFor(() => built(db), 8000), true, "the hour must be built after the failures");
    const failed = logged.filter(entry => entry.event === "background_failure" && entry.task === "dashboard_rollup");
    assert.equal(failed.length, 2);
    assert.equal(failed[0]!.service, "business-admin-server");
    assert.equal(logged.filter(entry => entry.task === "dashboard_projection").length, 0);
    const indexed = Number((await db.query<{ n: string }>("SELECT count(*) n FROM business_archive.security_audit_dashboard_index WHERE record_id='rollup-retry-record'")).rows[0]!.n);
    assert.equal(indexed, 1);
});
