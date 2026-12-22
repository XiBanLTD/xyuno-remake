import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { createBusinessAdmin } from "../../src/runtime/business-admin.js";
import { localCaseDatabase } from "../helpers/case-split-postgres.js";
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
const reply = (data: unknown) => JSON.stringify({ code: "ok", message: "ok", data });
test("business-admin starts the user sync timer at the configured interval and passes batch and concurrency to UserSync", { timeout: 30000 }, async t => {
    const server = await localCaseDatabase(), db = new Database(server.config, "public");
    const cleanups: (() => Promise<void>)[] = [];
    t.after(async () => {
        try {
            for (const close of cleanups.reverse()) await close();
        } finally {
            try { await db.close(); } finally { await server.close(); }
        }
    });
    await migrateCaseSchema(db);
    const accounts = Array.from({ length: 8 }, (_, index) => "sync-rate-" + index);
    const listTimes: number[] = [], detailTimes: number[] = [];
    let inFlight = 0, maxInFlight = 0;
    // Stands in for the Client: lists the accounts and serves slow detail reads so concurrent reads overlap.
    const client = await listen(createServer(async (req, res) => {
        const path = new URL(req.url!, "http://client.invalid").pathname;
        res.setHeader("Content-Type", "application/json");
        if (path === "/internal/v1/business-admin/product/accounts") {
            listTimes.push(Date.now());
            res.end(reply({ items: accounts.map(id => ({ id, revision: 1, tenant_id: "tenant-a", product_status: "active" })), next_cursor: null }));
            return;
        }
        const id = decodeURIComponent(path.slice("/internal/v1/business-admin/product/accounts/".length));
        detailTimes.push(Date.now());
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        await delay(150);
        inFlight--;
        res.end(reply({ id, revision: 1, tenant_id: "tenant-a", product_status: "active" }));
    }));
    cleanups.push(client.close);
    const business = createBusinessAdmin(server.config, client.origin, { origin: client.origin, token: "x".repeat(32) }, undefined, undefined,
        undefined, undefined, 2, undefined, { batch: 4, concurrency: 2, intervalMs: 1000 });
    cleanups.push(business.close);
    await business.ready;
    const deadline = Date.now() + 10000;
    while (listTimes.length < 2 && Date.now() < deadline) await delay(50);
    assert.ok(listTimes.length >= 2, "the sync timer did not fire twice");
    // The default 5 second timer cannot fire twice this quickly.
    const gap = listTimes[1]! - listTimes[0]!;
    assert.ok(gap >= 900 && gap < 2500, "timer gap " + gap + "ms does not match the 1000 ms setting");
    // The first round claims one batch of 4 of the 8 queued accounts, read two at a time.
    assert.equal(detailTimes.filter(time => time < listTimes[1]!).length, 4);
    assert.equal(maxInFlight, 2);
});
