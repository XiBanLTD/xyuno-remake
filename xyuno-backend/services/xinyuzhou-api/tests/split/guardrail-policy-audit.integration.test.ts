import {createServer, type Server} from "node:http";
import {createBusinessAdmin} from "../../src/runtime/business-admin.js";
import {ModerationUnavailableDelivery} from "../../src/runtime/moderation-unavailable.js";
import {createHttpApp} from "../../src/api/http-app.js";
import {BusinessError as HttpError} from "../../src/api/errors.js";
import {caseListener} from "../../src/api/cases/archive-listener.js";
import {registerModeration} from "../../src/api/security-audit/moderation.js";
import test from "node:test";
import assert from "node:assert/strict";
import { Database } from "../../src/data/database.js";
import { migrateCaseSchema } from "../../src/data/cases/migrations.js";
import { PgGuardrailPolicies } from "../../src/data/security-audit/policies.js";
import { PgModerationStore } from "../../src/data/security-audit/moderation.js";
import { PgAuditStore } from "../../src/data/security-audit/repository.js";
import { ModerationService } from "../../src/business/moderation/service.js";
import { GuardrailPolicies } from "../../src/business/moderation/policies.js";
import { RiskReviews } from "../../src/business/security-audit/risk-reviews.js";
import { PgRiskReviewStore } from "../../src/data/security-audit/risk-reviews.js";
import { SecurityAudit } from "../../src/business/security-audit/service.js";
import { localCaseDatabase } from "../helpers/case-split-postgres.js";

async function listen(server: Server) {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return {origin: "http://127.0.0.1:" + address.port,
        close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))};
}
const root = {id: "root", role: "superadmin"};
const scope = {tenant_id: "tenant-a", policy_ref: "policy", channel: "worker", scene: "private_chat", direction: "input"} as const;
const baseline = {ref: "policy", version: "baseline", mode: "enforce"} as const;
const request = { ...scope, operation_id: "op", request_id: "request", account_id: "account",
    model_id: "model", model_version: "1", input_attribution: "current_user", text: "synthetic fixture"} as const;

test("scoped policy changes are audited, isolated, versioned, and reversible", async () => {
    const fixture = await localCaseDatabase();
    const db = new Database(fixture.config);
    try {
        await migrateCaseSchema(db);
        const store = new PgGuardrailPolicies(db);
        const settings = new GuardrailPolicies(store);
        const service = new ModerationService([baseline], {
            check: async input => ({suggestion: "watch", labels: [], risk_level: "R2", request_id: "d-" + input.request_id}),
        }, new PgModerationStore(db), store);
        const first = {...scope, revision: 0, reason: "start pilot", mode: "off", timeout_ms: 250, requests_per_minute: 1};
        await assert.rejects(settings.change({id: "dealer", role: "dealer"}, first));
        assert.equal((await settings.change(root, first)).mode, "off");
        const off = await service.check(request);
        assert.equal(off.allowed, true);
        assert.equal((await service.check({...request, tenant_id: "tenant-b"})).allowed, false);
        assert.equal((await service.check({...request, request_id: "direct", channel: "direct"})).allowed, false);
        const observed = await settings.change(root, {...first, revision: 1, mode: "observe"});
        assert.equal(observed.revision, 2);
        assert.equal((await service.check(request)).allowed, false, "same request must not switch to a new policy");
        assert.equal((await service.check({...request, request_id: "observe"})).allowed, true);
        assert.equal((await service.check({...request, request_id: "rate"})).allowed, false);
        const lapse = await db.query<{reason: string}>(`SELECT raw->>'failure_reason' AS reason
          FROM business_archive.security_audit_records WHERE raw->>'request_id'='rate'`);
        assert.equal(lapse.rows[0].reason, "moderation_rate_limited");
        const {mode: _mode, timeout_ms: _timeout, requests_per_minute: _rate, ...rollback} = first;
        await assert.rejects(settings.change(root, {...rollback, revision: 1, target_revision: 1}, true));
        const restored = await settings.change(root, {...rollback, revision: 2, target_revision: 1, reason: "revert pilot"}, true);
        assert.equal(restored.revision, 3);
        assert.equal(restored.mode, "off");
        assert.equal(restored.rollback_revision, 1);
        assert.deepEqual((await settings.history(root, scope)).items.map(row => [row.revision, row.actor_id]), [[3,"root"],[2,"root"],[1,"root"]]);

        const timeoutScope = {...scope, channel: "conversation"} as const;
        await settings.change(root, {...first, ...timeoutScope, mode: "enforce"});
        const slow = new ModerationService([baseline], {
            check: async (_input, signal) => new Promise((_, reject) => {
                signal!.addEventListener("abort", () => reject(signal!.reason), {once: true});
            }),
        }, new PgModerationStore(db), store);
        // Keep the event loop alive while verifying the actual configured abort signal.
        const timeout = setTimeout(() => {}, 1500);
        try {
            assert.equal((await slow.check({...request, ...timeoutScope, request_id: "timeout"})).allowed, false);
        } finally {
            clearTimeout(timeout);
        }
        const timing = await db.query<{reason: string}>(`SELECT raw->>'failure_reason' AS reason
          FROM business_archive.security_audit_records WHERE raw->>'request_id'='timeout'`);
        assert.equal(timing.rows[0].reason, "moderation_timeout");
    } finally {
        await db.close();
        await fixture.close();
    }
});

test("active and verified historical detections reconcile in both arrival orders, preserving true reruns and tenant ambiguity", async () => {
    const fixture = await localCaseDatabase();
    const db = new Database(fixture.config);
    try {
        await migrateCaseSchema(db);
        const actions = new ModerationService([baseline], {
            check: async input => ({
                provider: "aliyun_green", provider_account_id: "fixture-account", region: "cn-shanghai",
                suggestion: "block", labels: [], risk_level: "R4", request_id: input.text,
            }),
        }, new PgModerationStore(db));
        const audit = new PgAuditStore(db);
        const time = new Date(Date.now() - 5 * 60000).toISOString();
        await db.query("UPDATE business_archive.security_audit_settings SET start_at=now()-interval '1 hour'");
        const history = new SecurityAudit(audit, {
            configured: () => true,
            read: async () => ({query_request_id: "fixture-query", total: 2,
                provider_identity: {provider: "aliyun_green", region: "cn-shanghai"},
                items: ["active-first", "history-first"].map(RequestId => ({RequestId, RequestTime: time,
                    AccountId: "fixture-account", ServiceCode: "query_security_check_pro", RiskLevel: "low"})),
            }),
        });
        const check = (text: string, id = text, tenant_id = "tenant-a") => actions.check({...request,
            text, tenant_id, request_id: id, operation_id: id});
        await check("active-first");
        await history.sync(root);
        await check("history-first");
        await check("history-first");
        await check("real-rerun");
        const filter = {page: 1, page_size: 10, kind: "all", linked: "", q: "", risk_level: ""} as const;
        const visible = await history.list(root, filter);
        assert.equal(visible.total, 3);
        assert.ok(visible.items.every(row => row.raw.source === "realtime_guardrail"));
        const reviews = new RiskReviews(new PgRiskReviewStore(db));
        const orders = await reviews.list(root, {tenant_id:"tenant-a"});
        assert.equal(orders.items.length, 3);
        const selected = orders.items[0]!;
        await reviews.decide(root, selected.id, {revision: 0, conclusion: "dismissed", reason: "fixture false positive"});
        const evidence = await history.detail(root, selected.audit_record_id);
        assert.equal(evidence.risk_level, "R4", "human decision cannot overwrite a detection");
        assert.equal((await reviews.detail(root, selected.id)).state, "dismissed");
        assert.equal((await history.exportRecords(root, filter)).record_count, 3);
        const dashboard = await history.dashboard(root, "all", "input", undefined, undefined, {audit_source: "realtime"});
        assert.equal(dashboard.total, 3);
        assert.equal(dashboard.risk_count, 3);
        const profile = await history.user(root, "account", "tenant-a");
        assert.equal(profile.risk_profile?.ai_hits, 3);
        assert.equal(profile.risk_profile?.dismissed, 1);
        assert.equal(profile.risk_profile?.confirmed_user_violations, 0);

        const stored = await db.query<{reconciled: number}>(`SELECT count(*)::int AS reconciled
            FROM business_archive.security_audit_records WHERE reconciled_to IS NOT NULL`);
        assert.equal(stored.rows[0].reconciled, 2);
        await check("history-first", "tenant-b-check", "tenant-b");
        assert.equal((await history.list(root, filter)).total, 5, "ambiguous provider IDs stay in history without assignment");
        const tenant = await history.list({id: "tenant-a", role: "dealer", tenant_id: "tenant-a", permissions: ["product.security-risk.review"]}, filter);
        assert.equal(tenant.total, 3);
        assert.ok(tenant.items.every(row => row.tenant_id === "tenant-a"));
    } finally {
        await db.close();
        await fixture.close();
    }
});

test("formal Business policy routes authenticate, validate revision and return audit history", async () => {
    const fixture = await localCaseDatabase();
    const db = new Database(fixture.config);
    const resources: Array<() => Promise<void>> = [];
    try {
        await migrateCaseSchema(db);
        const management = await listen(createServer((req, res) => {
            const auth = req.headers.authorization;
            res.setHeader("Content-Type", "application/json");
            if (auth !== "Bearer root-fixture" && auth !== "Bearer dealer-fixture") {
                res.statusCode = 401;
                res.end("{}");
                return;
            }
            res.end(JSON.stringify({principal: auth === "Bearer root-fixture" ? root : {id: "dealer", role: "dealer"}}));
        }));
        resources.push(management.close);
        const runtime = createBusinessAdmin(fixture.config, management.origin, undefined, undefined);
        resources.push(runtime.close);
        const admin = await listen(createServer(createHttpApp(runtime, error => error instanceof HttpError ? error : undefined, "business-admin")));
        resources.push(admin.close);
        const base = admin.origin + "/admin/v1/product/security-audit/guardrail-policies";
        const read = (token: string) => fetch(base + "?" + new URLSearchParams(scope), {headers: {Authorization: "Bearer " + token}});
        const write = (body: object, method = "PATCH") => fetch(base + (method === "POST" ? "/rollback" : ""), {
            method, headers: {Authorization: "Bearer root-fixture", "Content-Type": "application/json"}, body: JSON.stringify(body),
        });
        assert.equal((await read("bad-fixture")).status, 401);
        assert.equal((await read("dealer-fixture")).status, 403);
        const first = {...scope, revision: 0, mode: "observe", timeout_ms: 250, requests_per_minute: 5, reason: "fixture"};
        assert.equal((await write(first)).status, 200);
        assert.equal((await write(first)).status, 409);
        assert.equal((await write({...first, revision: 1, timeout_ms: 249})).status, 400);
        assert.equal((await write({...first, revision: 1, mode: "enforce"})).status, 200);
        assert.equal((await write({...scope, revision: 2, target_revision: 1, reason: "fixture rollback"}, "POST")).status, 200);
        const metricPath=admin.origin+"/admin/v1/product/security-audit/dashboard/metrics";
        const metricCall=(path:string,token:string)=>fetch(metricPath+path,{headers:{Authorization:"Bearer "+token}});
        assert.equal((await metricCall("/records/export","dealer-fixture")).status,403);
        assert.equal((await metricCall("/records/export","root-fixture")).status,200);
        const exports=await db.query("SELECT actor_id,access_kind,row_count FROM business_archive.moderation_audit_access WHERE access_kind='export_moderation_metrics'");
        assert.deepEqual(exports.rows,[{actor_id:"root",access_kind:"export_moderation_metrics",row_count:0}]);
        const history = await (await read("root-fixture")).json() as {data: {items: {mode: string; rollback_revision: number | null; actor_id: string}[]}};
        assert.deepEqual(history.data.items.map(({mode, rollback_revision, actor_id}) => [mode, rollback_revision, actor_id]),
            [["observe",1,"root"],["enforce",null,"root"],["observe",null,"root"]]);
        // PG14: only the latest 100 revisions are listed; has_more says whether older ones were left out.
        type Page = {data: {items: {revision: number}[]; has_more: boolean}};
        const page = async () => await (await read("root-fixture")).json() as Page;
        assert.equal((await page()).data.has_more, false);
        const addRevisions = (from: number, to: number) => db.query(
            `INSERT INTO business_archive.guardrail_policy_changes(tenant_id,policy_ref,channel,scene,direction,revision,mode,timeout_ms,requests_per_minute,actor_id,reason)
             SELECT $1,$2,$3,$4,$5,n,'observe',250,5,'root','bulk' FROM generate_series($6::int,$7::int) n`,
            [scope.tenant_id, scope.policy_ref, scope.channel, scope.scene, scope.direction, from, to]);
        await addRevisions(4, 100);
        const exact = await page();
        assert.equal(exact.data.items.length, 100);
        assert.equal(exact.data.has_more, false);
        await addRevisions(101, 101);
        const more = await page();
        assert.equal(more.data.items.length, 100);
        assert.equal(more.data.has_more, true);
        assert.deepEqual([more.data.items[0]!.revision, more.data.items.at(-1)!.revision], [101, 2], "revision 1 is the one left out");
    } finally {
        for (const close of resources.reverse()) await close();
        await db.close();
        await fixture.close();
    }
});

test("unavailable guardrail metadata survives a Business outage and redelivery without rerunning detection", async () => {
    const fixture = await localCaseDatabase();
    const db = new Database(fixture.config);
    const resources: Array<() => Promise<void>> = [];
    try {
        await db.migrate();
        await migrateCaseSchema(db);
        const token = "fixture-token-" + "z".repeat(32);
        let calls = 0;
        const service = new ModerationService([baseline], {
            check: async (input) => {
                calls++;
                if (input.operation_id === "blocked-delivery")
                    return {suggestion: "block", labels: ["sexual"], risk_level: "R3", request_id: "blocked-fixture"};
                return {suggestion: "pass", labels: [], risk_level: "R0", request_id: "after-recovery"};
            },
        }, new PgModerationStore(db));
        let online = false;
        const ingress = caseListener(token, async () => {}, app => registerModeration(app, service, async () => {
            if (!online) throw new HttpError(503, "unavailable", "fixture offline");
        }));
        const receiver = await listen(ingress);
        resources.push(receiver.close);
        const delivery = new ModerationUnavailableDelivery(db, {origin: receiver.origin, token});
        const {text: _text, ...metadata} = request;
        const event = {...metadata, failure_reason: "moderation_peer_unavailable", occurred_at: new Date().toISOString()} as const;
        const query = () => db.query<{count: number}>("SELECT count(*)::int AS count FROM moderation_unavailable_outbox");
        const hidden = await fetch(receiver.origin + "/internal/v1/inference-moderation/unavailable", {
            method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(event),
        });
        assert.equal(hidden.status, 401);
        const disallowText = await fetch(receiver.origin + "/internal/v1/inference-moderation/unavailable", {
            method: "POST", headers: {"Content-Type": "application/json", Authorization: "Bearer " + token},
            body: JSON.stringify({...event, text: "fixture original"}),
        });
        assert.equal(disallowText.status, 400);
        await Promise.all([delivery.outbox.record(event), delivery.outbox.record(event)]);
        assert.equal((await query()).rows[0].count, 1);
        await assert.rejects(delivery.resume());
        assert.equal((await query()).rows[0].count, 1);
        await db.query("UPDATE moderation_unavailable_outbox SET retry_after=now()");
        online = true;
        await delivery.resume();
        assert.equal((await query()).rows[0].count, 0);
        await delivery.outbox.record(event);
        await delivery.resume();
        assert.equal(calls, 0);
        const rows = await db.query<{id: string; raw: {failure_reason: string}; reconciled_to: string | null}>(
            "SELECT id,raw,reconciled_to FROM business_archive.security_audit_records");
        assert.equal(rows.rows.length, 1);
        assert.equal(rows.rows[0].raw.failure_reason, "moderation_peer_unavailable");
        assert.equal(rows.rows[0].reconciled_to, null);
        await service.check(request);
        const restored = await db.query<{reconciled_to: string | null}>(
            "SELECT reconciled_to FROM business_archive.security_audit_records WHERE id=$1", [rows.rows[0].id]);
        assert.match(restored.rows[0].reconciled_to ?? "", /^guardrail:/);
        assert.equal(calls, 1);
        // A late relay acknowledgement after Business already completed the same check is still idempotent.
        await delivery.outbox.record({...event, occurred_at: new Date().toISOString()});
        await delivery.resume();
        assert.equal((await query()).rows[0].count, 0);
        assert.equal((await db.query("SELECT id FROM business_archive.security_audit_records WHERE reconciled_to IS NULL")).rows.length, 1);
        await delivery.outbox.record({...event, tenant_id: "tenant-b"});
        await delivery.resume();
        const foreign = await db.query<{risk_level: string | null; reconciled_to: string | null}>(
            "SELECT risk_level,reconciled_to FROM business_archive.security_audit_records WHERE tenant_id='tenant-b'");
        assert.deepEqual(foreign.rows, [{risk_level: null, reconciled_to: null}]);
        const blocked={...metadata,operation_id:"blocked-delivery",failure_reason:"moderation_blocked",
            occurred_at:new Date().toISOString()} as const;
        assert.equal((await service.check({...request,operation_id:blocked.operation_id})).blocked_by_risk,true);
        for(const tenant_id of ["tenant-b",metadata.tenant_id,metadata.tenant_id]) {
            await delivery.outbox.record({...blocked,tenant_id});
            await delivery.resume();
            assert.equal((await query()).rows[0].count,0);
        }
        assert.equal(calls,2);
        assert.equal((await db.query("SELECT 1 FROM business_archive.moderation_gate_observations")).rowCount,1);
    } finally {
        for (const close of resources.reverse()) await close();
        await db.close();
        await fixture.close();
    }
});
