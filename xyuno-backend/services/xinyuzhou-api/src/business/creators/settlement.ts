import { fields, requireValue, text } from '../rules.js';
import { enumValue, id as newId } from '../product/values.js';
import type { AdminActor } from '../ports/product-operations-admin.js';
import type { AdjustmentEvidence, AdjustmentKind, CreatorAdminRepository, Reversal } from '../ports/creator-revenue.js';
import { settleDay } from './revenue.js';
export const settlePermission = 'product.creator.settle';
/** A superadmin always may; another operator needs the permission granted to their identity (K10). */
export function maySettle(actor: { role: string; permissions?: unknown; capabilities?: unknown }): boolean {
    return actor.role === 'superadmin' || [actor.permissions, actor.capabilities].some(grants => Array.isArray(grants) && grants.includes(settlePermission));
}
export const validDay = (day: unknown): day is string =>
    typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
const decimal = (value: unknown, max: number) => {
    requireValue(/^[0-9]{1,4}(\.[0-9]{1,6})?$/.test(String(value)) && Number(value) <= max, 'invalid_rule', '请核对比例、单位成本及电池包系数，最多六位小数。');
    return String(value);
};
const micros = (value: unknown) => { requireValue(typeof value === 'string' && /^\d{1,30}$/.test(value), 'invalid_reversal', '请核对冲正额并填写原因。'); return value; };
/** The operator's detail record of what they did; the caller writes it with the request's audit. */
export type Audit = (action: string, resource: string, details: Record<string, unknown>, tenant: string | null) => Promise<unknown>;
/** The operator's side of creator revenue (batch 5): the rules, the days and their totals, and the requests that correct a day. */
export class CreatorSettlement {
    constructor(private readonly repository: CreatorAdminRepository) { }
    /** One day (yesterday by default) per author and work, the rule versions and the latest batches. A tenant operator sees only their tenant's authors. */
    async read(actor: AdminActor, tenant: string | null, query: Readonly<Record<string, string | null | undefined>>) {
        const requested = text(query.tenant_id || '', 'tenant_id', 160);
        requireValue(!tenant || !requested || tenant === requested, 'permission_denied', '只能查看本租户的创作者分成。', 'forbidden');
        const scope = tenant ?? (requested || null);
        const day = query.day || new Date(Date.parse(await this.repository.today()) - 86_400_000).toISOString().slice(0, 10);
        requireValue(validDay(day), 'invalid_day', '请选择结算日期。');
        const page = Math.max(1, Math.min(100_000, parseInt(query.page ?? '', 10) || 1));
        const filter = text(query.q || '', '搜索', 120);
        const view = await this.repository.dayView(day, scope, filter, (page - 1) * 30);
        return { ...view, day, page, tenant_id: scope, rules: await this.repository.rules(20), batches: await this.repository.batches(scope, 30),
            adjustments: await this.repository.adjustments(scope, 20), tenants: scope ? [] : await this.repository.tenants(), can_configure: actor.role === 'superadmin', can_reconcile: maySettle(actor) };
    }
    /** One admin write: a rule is published at once; a correction is only recorded, for a work order to approve. */
    async write(actor: AdminActor, tenant: string | null, body: unknown, audit: Audit) {
        requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', '请求内容必须是 JSON 对象。');
        const action = enumValue((body as Record<string, unknown>).action, ['rules', 'retry', 'reverse'] as const, 'action');
        return action === 'rules' ? this.publishRule(actor, body as Record<string, unknown>) : this.request(actor, tenant, action, body as Record<string, unknown>, audit);
    }
    /**
     * Publishes a rule version, which takes effect tomorrow (Beijing time). Only the version the operator saw may be replaced.
     * Superadmin only: it decides how much of what readers spend goes to authors.
     */
    private async publishRule(actor: AdminActor, body: Record<string, unknown>) {
        fields(body, ['action', 'version', 'enabled', 'rate', 'cost', 'factor', 'exchange', 'minimum', 'settle_time']);
        requireValue(actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以配置创作者分成。', 'forbidden');
        const rate = decimal(body.rate, 100), cost = decimal(body.cost, 9999), factor = decimal(body.factor, 100);
        const { exchange, minimum, enabled, settle_time: settleTime } = body;
        requireValue([exchange, minimum].every(n => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 9999) && typeof enabled === 'boolean'
            && typeof settleTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(settleTime) && Number(rate) * Number(factor) * (exchange as number) < 100,
            'invalid_rule', '请检查结算时间、兑换参数及比例，返还率必须低于 100%。');
        await this.repository.lock();
        requireValue(await this.repository.latestRuleVersion() === body.version, 'revision_conflict', '配置已更新，请刷新后重试。', 'conflict');
        return this.repository.insertRule({ enabled, rate, cost, factor, exchange: exchange as number, minimum: minimum as number, settle_time: settleTime }, actor.id);
    }
    /**
     * A request to settle a day again (`retry`, superadmin: it recomputes every author's day) or to reverse part of one work's day
     * (`reverse`, a superadmin or an operator with the permission, for an author of their own tenant). The request is frozen as it is
     * made and waits for a work order; nothing about any author's account changes until the order is approved.
     */
    private async request(actor: AdminActor, tenant: string | null, kind: AdjustmentKind, body: Record<string, unknown>, audit: Audit) {
        fields(body, kind === 'retry' ? ['action', 'tenant_id', 'day', 'reason'] : ['action', 'tenant_id', 'day', 'author', 'publication', 'previous', 'target', 'reason']);
        requireValue(maySettle(actor), 'permission_denied', '没有补结或冲正的权限。', 'forbidden');
        requireValue(kind === 'reverse' || actor.role === 'superadmin', 'permission_denied', '仅超级管理员可以申请补结整日。', 'forbidden');
        const named = typeof body.tenant_id === 'string' && body.tenant_id ? text(body.tenant_id, 'tenant_id', 160) : null;
        requireValue(tenant === null || named === null || named === tenant, 'permission_denied', '只能处理本租户的创作者分成。', 'forbidden');
        const owner = tenant ?? named;
        requireValue(owner && await this.repository.tenantExists(owner), 'tenant_required', '请指定审批工单所属的租户。');
        requireValue(validDay(body.day) && body.day < await this.repository.today(), 'invalid_day', '请选择早于今天的结算日期。');
        const day = body.day;
        const reason = text(body.reason ?? '', '原因', 300, kind === 'reverse').trim();
        let author: string | null = null, publication: string | null = null;
        const evidence: AdjustmentEvidence = { reason };
        if (kind === 'retry') {
            requireValue(await this.repository.dueRule(day), 'settlement_not_ready', '该日未启用分成或还未到结算时间。', 'conflict');
        }
        else {
            author = text(body.author, '作者', 120, true);
            publication = text(body.publication, '作品', 120, true);
            const previous = micros(body.previous), target = micros(body.target);
            const row = await this.repository.dayWork(day, author, publication);
            requireValue(row, 'not_found', '该日没有这位作者这部作品的核销记录。', 'missing');
            requireValue(row.tenant_id === owner, 'permission_denied', '作者不属于该租户。', 'forbidden');
            requireValue(row.reversed === previous && target !== previous && BigInt(target) <= BigInt(row.micros), 'invalid_reversal', '冲正金额超出核销额、未改变或记录已有更新。', 'conflict');
            Object.assign(evidence, { previous, target, title: row.title, author_name: row.author_name, micros: row.micros });
        }
        await this.repository.lock();
        requireValue(!await this.repository.hasOpenAdjustment(kind, day, author, publication), 'adjustment_pending', '已有同一对象的申请正在审批。', 'conflict');
        const key = newId('creator_adjustment');
        await this.repository.insertAdjustment({ id: key, tenant_id: owner, account_id: actor.id, kind, day, author_id: author, publication_id: publication, evidence });
        await audit('creator.' + kind + '.request', key, { adjustment_id: key, kind, day, author, publication, ...evidence }, owner);
        return { id: key, status: 'pending', kind, day };
    }
    /**
     * The work order's decision on a request. Approving settles the day, with the reversal if it is one, in this transaction: if the day
     * has moved since the request was made, the step fails whole, the request stays open and the order shows the failure. A repeat of a
     * decision returns what was decided; a different one is refused.
     */
    async decide(actor: AdminActor, scope: string | null, adjustmentId: string, body: unknown, audit: Audit) {
        fields(body, ['conclusion', 'reason', 'work_order_revision']);
        const conclusion = enumValue(body.conclusion, ['approved', 'rejected'] as const, 'conclusion');
        const reason = text(typeof body.reason === 'string' ? body.reason.trim() : body.reason ?? '', '结论说明', 2000, conclusion === 'rejected');
        requireValue(typeof body.work_order_revision === 'number' && Number.isSafeInteger(body.work_order_revision) && body.work_order_revision > 0, 'revision_required', '审批版本无效。');
        const row = await this.repository.lockAdjustment(text(adjustmentId, 'id', 160, true));
        // An operator limited to a tenant sees only that tenant's requests; anything else is simply not there.
        requireValue(row && (scope === null || row.tenant_id === scope), 'not_found', '申请不存在。', 'missing');
        if (row.status !== 'pending') {
            requireValue(row.conclusion === conclusion && row.reason === reason && row.reviewed_by === actor.id, 'idempotency_conflict', '该申请已有不同的结论。', 'conflict');
            return { id: row.id, status: row.status, result: row.result, replay: true };
        }
        if (conclusion === 'rejected') {
            await this.repository.decideAdjustment(row.id, 'rejected', reason, actor.id, null);
            await audit('creator.' + row.kind + '.reject', row.id, { adjustment_id: row.id, kind: row.kind, day: row.day, reason }, row.tenant_id);
            return { id: row.id, status: 'rejected', result: null };
        }
        const change: Reversal | null = row.kind === 'reverse'
            ? { author: row.author_id!, publication: row.publication_id!, target: row.evidence.target!, previous: row.evidence.previous!, reason: row.evidence.reason } : null;
        const settled = await settleDay(this.repository, row.day, actor.id, change);
        const result = { postings: settled.postings, unassigned: settled.unassigned };
        await this.repository.decideAdjustment(row.id, 'approved', reason, actor.id, result);
        await audit('creator.' + row.kind + '.apply', row.id, { adjustment_id: row.id, kind: row.kind, day: row.day, author: row.author_id, publication: row.publication_id, ...row.evidence, ...result }, row.tenant_id);
        return { id: row.id, status: 'approved', result };
    }
}
