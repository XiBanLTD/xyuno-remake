import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import test from "node:test";
import { BusinessError as HttpError } from "../../src/api/errors.js";
import { createHttpApp } from "../../src/api/http-app.js";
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

// Task 7.9 wiring: serviceConfig(...).dashboardTotalCap reaches PgAuditStore through server.ts and createBusinessAdmin.
test("AUDIT_DASHBOARD_TOTAL_CAP reaches the business-admin audit store: detail responses are capped, 0 keeps the uncapped response", { timeout: 60000 }, async t => {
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
    // 1,001 visible records inside the default 30-day period; the cap's lower bound is 1,000.
    await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,raw,account_id,tenant_id)
        SELECT 'cap-'||g,'det-'||g,'chat_detection',now()-make_interval(secs=>g),'R1','{"source":"realtime_guardrail","direction":"input","status":"detected"}'::jsonb,'a'||(g%10),'t1'
        FROM generate_series(1,1001) g`);

    const operator = randomUUID();
    const management = await listen(createServer((req, res) => {
        const authenticated = req.headers.authorization === "Bearer " + operator;
        res.writeHead(authenticated ? 200 : 401, { "Content-Type": "application/json" });
        res.end(JSON.stringify(authenticated ? { principal: { id: "cap-operator", role: "superadmin" } } : {}));
    }));
    cleanups.push(management.close);

    async function start(capSetting: string | undefined) {
        const environment: NodeJS.ProcessEnv = { BUSINESS_ADMIN_DATABASE_URL: "postgres://unused", XINYUZHOU_LEGACY_MODE: "none" };
        if (capSetting !== undefined) environment.AUDIT_DASHBOARD_TOTAL_CAP = capSetting;
        const config = { ...serviceConfig(environment, true), postgres: postgres.config, management: management.origin, guardrailPoolMax: 2 } as any;
        const server = createXinyuzhouServer({ role: "business-admin", config, caseArchiveToken: randomUUID(), drainTimeoutMs: 5000 });
        cleanups.push(() => server.closeRuntime());
        const business = server.business as Extract<typeof server.business, { health: unknown }>;
        const admin = await listen(createServer(createHttpApp(business, error => error instanceof HttpError ? error : undefined, "business-admin")));
        cleanups.push(admin.close);
        await business.ready;
        return { config, admin: admin.origin };
    }
    const get = async (origin: string, path: string) => {
        const response = await fetch(origin + "/admin/v1/product/security-audit/dashboard/" + path, { headers: { Authorization: "Bearer " + operator } });
        assert.equal(response.status, 200);
        return (await response.json() as any).data;
    };

    // Production default: serviceConfig supplies 10,000, so 1,001 records are not capped but the response now reports has_next.
    const defaults = await start(undefined);
    assert.equal(defaults.config.dashboardTotalCap, 10000);
    const uncappedByDefault = await get(defaults.admin, "records?page=1&page_size=20");
    assert.equal(uncappedByDefault.total, 1001);
    assert.equal(uncappedByDefault.total_capped, false);
    assert.equal(uncappedByDefault.has_next, true);

    // A configured cap of 1,000 is applied.
    const capped = await start("1000");
    const page = await get(capped.admin, "records?page=1&page_size=20");
    assert.equal(page.total, 1000);
    assert.equal(page.total_capped, true);
    assert.equal(page.has_next, true);
    assert.equal(page.items.length, 20);

    // 0 disables the cap: legacy response shape, exact total.
    const off = await start("0");
    const exact = await get(off.admin, "records?page=1&page_size=20");
    assert.equal(exact.total, 1001);
    assert.ok(!("total_capped" in exact) && !("has_next" in exact));

    // The summary served by the same runtime reports how many records it merged from outside the index.
    const summary = await get(off.admin, "");
    assert.equal(summary.total, 1001);
    assert.equal(summary.unprojected_count, 1001);
});
