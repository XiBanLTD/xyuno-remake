import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import test from "node:test";
import type { PoolClient } from "pg";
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
// PG9 U5/U6 wiring: serviceConfig(...).auditUsersForceLegacy reaches PgAuditStore through server.ts and createBusinessAdmin, and decides which read
// the user list and its export take: the direct read of the audit table (1) or the pre-aggregation (0 or unset).
test("AUDIT_USERS_FORCE_LEGACY reaches the business-admin audit store: 1 reads the audit table directly for the list and the export, 0 and unset read the pre-aggregation", { timeout: 60000 }, async t => {
    const postgres = temporaryPostgres();
    const db = new Database(postgres.config, "public");
    const cleanups: (() => Promise<void>)[] = [];
    // The server runs in this process: record the statements of every transaction while a request is served.
    const original = Database.prototype.transaction;
    let statements: string[] = [];
    Database.prototype.transaction = function (this: Database, run: (client: PoolClient) => Promise<unknown>, options?: object) {
        return (original as any).call(this, (client: PoolClient) => run(new Proxy(client, {
            get(target, property) {
                if (property === "query") return (query: unknown, values?: unknown[]) => { statements.push(typeof query === "string" ? query : (query as { text: string }).text); return (target.query as any)(query, values); };
                const member = (target as any)[property];
                return typeof member === "function" ? member.bind(target) : member;
            },
        })), options);
    } as typeof original;
    t.after(async () => {
        Database.prototype.transaction = original;
        try {
            for (const close of cleanups.reverse()) await close();
        } finally {
            try { await db.close(); } finally { postgres.close(); }
        }
    });
    await migrateCaseSchema(db);
    await db.query(`INSERT INTO business_archive.security_audit_records(id,detection_request_id,service_code,request_time,risk_level,raw,account_id,tenant_id,labels)
        SELECT 'user-'||g,'det-'||g,'chat_detection',now()-make_interval(hours=>g),'high','{"source":"provider_history"}'::jsonb,'a'||(g%7),'t1','ads'
        FROM generate_series(1,200) g`);
    const operator = randomUUID();
    const management = await listen(createServer((req, res) => {
        const authenticated = req.headers.authorization === "Bearer " + operator;
        res.writeHead(authenticated ? 200 : 401, { "Content-Type": "application/json" });
        res.end(JSON.stringify(authenticated ? { principal: { id: "legacy-operator", role: "superadmin" } } : {}));
    }));
    cleanups.push(management.close);
    async function start(setting: string | undefined) {
        const environment: NodeJS.ProcessEnv = { BUSINESS_ADMIN_DATABASE_URL: "postgres://unused", XINYUZHOU_LEGACY_MODE: "none" };
        if (setting !== undefined) environment.AUDIT_USERS_FORCE_LEGACY = setting;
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
        statements = [];
        const response = await fetch(origin + "/admin/v1/product/security-audit/" + path, { headers: { Authorization: "Bearer " + operator } });
        assert.equal(response.status, 200, path);
        const read = [...statements];
        statements = [];
        return { read, body: path.includes("export") ? await response.text() : (await response.json() as any).data };
    };
    // The pre-aggregated read names its per-user rows (`users`); the direct read groups the audit table twice (total and page).
    const preAggregated = (read: string[]) => read.some(text => text.includes("users AS MATERIALIZED"));
    const direct = (read: string[]) => read.some(text => text.includes("GROUP BY r.account_id,r.tenant_id")) && !preAggregated(read);
    const outputs: { users: unknown; exported: string }[] = [];
    for (const setting of [undefined, "0", "1"]) {
        const { config, admin } = await start(setting);
        assert.equal(config.auditUsersForceLegacy, setting === "1");
        const users = await get(admin, "users?page=1&page_size=5");
        const exported = await get(admin, "users/export");
        const detail = await get(admin, "users/a1?tenant_id=t1");
        assert.equal(users.body.total, 7, String(setting));
        if (setting === "1") {
            assert.ok(direct(users.read), "list reads the audit table directly with the switch at 1");
            assert.ok(direct(exported.read), "export reads the audit table directly with the switch at 1");
        } else {
            assert.ok(preAggregated(users.read), "list reads the pre-aggregation with the switch at " + String(setting));
            assert.ok(preAggregated(exported.read), "export reads the pre-aggregation with the switch at " + String(setting));
        }
        // The detail read has no pre-aggregated form and is the same either way.
        assert.ok(!preAggregated(detail.read));
        outputs.push({ users: users.body, exported: exported.body });
    }
    // Either read answers the same list and the same CSV.
    for (const output of outputs.slice(1)) {
        assert.deepStrictEqual(output.users, outputs[0].users);
        assert.equal(output.exported, outputs[0].exported);
    }
    assert.ok(outputs[0].exported.length > 0);
});
