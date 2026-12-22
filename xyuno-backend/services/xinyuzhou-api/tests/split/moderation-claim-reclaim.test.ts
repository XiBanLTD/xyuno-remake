import assert from "node:assert/strict";
import test from "node:test";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { Database } from "../../src/data/database.js";
import { PgModerationStore } from "../../src/data/security-audit/moderation.js";
import { ModerationService, type ModerationInput } from "../../src/business/moderation/service.js";
import { temporaryPostgres } from "../helpers/postgres.mjs";

const input: ModerationInput = {
    operation_id: "op-reclaim", request_id: "req-reclaim", tenant_id: "tenant", account_id: "account",
    model_id: "model", model_version: "1", policy_ref: "p", direction: "output", text: "synthetic",
};

test("a stuck guardrail claim is taken again after 30 seconds and not before", { timeout: 30000 }, async t => {
    const postgres = temporaryPostgres();
    const db = new Database(postgres.config, "public");
    t.after(async () => { try { await db.close(); } finally { postgres.close(); } });
    await migrateCaseSchema(db);
    let calls = 0, reclaimed = 0, fail = false;
    const service = new ModerationService([{ ref: "p", mode: "enforce" }], {
        async check() {
            calls++;
            if (fail) throw new Error("moderation_upstream_failed");
            return { suggestion: "pass", request_id: "provider", labels: [], risk_level: "R0" };
        },
    }, new PgModerationStore(db), undefined, () => { reclaimed++; });
    const events: Record<string, unknown>[] = [];
    const warn = console.warn;
    console.warn = (message: unknown) => { try { events.push(JSON.parse(String(message))); } catch { warn(message); } };
    t.after(() => { console.warn = warn; });
    const row = async () => (await db.query<{ id: string; created_at: Date; completed_at: Date | null; content_digest: string }>(
        "SELECT id,created_at,completed_at,content_digest FROM business_archive.moderation_requests")).rows;

    // New id: fresh, detector called, record completed.
    assert.equal((await service.check(input)).status, "completed");
    assert.equal(calls, 1);
    const [first] = await row();
    assert.ok(first.completed_at);
    assert.equal(events.length, 0);

    // Completed: not claimed again even when old.
    await db.query("UPDATE business_archive.moderation_requests SET created_at=now()-interval '31 seconds'");
    assert.equal((await service.check(input)).status, "completed");
    assert.equal(calls, 1);

    // Unfinished and within 30 seconds: pending, detector untouched.
    await db.query("UPDATE business_archive.moderation_requests SET completed_at=NULL,created_at=now()-interval '29 seconds'");
    const pending = await service.check(input);
    assert.equal(pending.status, "pending");
    assert.equal(pending.allowed, false);
    assert.equal(calls, 1);
    assert.equal(reclaimed, 0);

    // Unfinished for 31 seconds: claimed again, created_at refreshed, digest kept, log and counter recorded.
    await db.query("UPDATE business_archive.moderation_requests SET created_at=now()-interval '31 seconds'");
    const before = Date.now();
    assert.equal((await service.check(input)).status, "completed");
    assert.equal(calls, 2);
    assert.equal(reclaimed, 1);
    const [again] = await row();
    assert.ok(again.created_at.getTime() >= before - 1000);
    assert.equal(again.content_digest, first.content_digest);
    assert.ok(again.completed_at);
    assert.equal(events.length, 1);
    assert.equal(events[0].event, "guardrail.request_reclaimed");
    assert.equal(events[0].id, first.id.slice(0, 12));
    assert.ok(!JSON.stringify(events[0]).includes(input.text));

    // The first audit record is kept (ON CONFLICT DO NOTHING).
    assert.equal((await db.query("SELECT 1 FROM business_archive.security_audit_records WHERE id=$1", ["guardrail:" + first.id])).rowCount, 1);

    // Two simultaneous reclaims of a stuck record: exactly one reaches the detector.
    await db.query("UPDATE business_archive.moderation_requests SET completed_at=NULL,created_at=now()-interval '31 seconds'");
    calls = 0;
    await Promise.all([service.check(input), service.check(input)]);
    assert.equal(calls, 1);
});
