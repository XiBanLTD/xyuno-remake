import { fields, requireValue, text } from '../rules.js';
import { enumValue } from '../product/values.js';
import type { AdminActor } from '../ports/product-operations-admin.js';
import type { CreatorAdminRepository } from '../ports/creator-revenue.js';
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
/** The operator's side of creator revenue (batch 5): the rules, the days and their totals. */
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
            can_configure: actor.role === 'superadmin', can_reconcile: maySettle(actor) };
    }
    /**
     * Publishes a rule version, which takes effect tomorrow (Beijing time). Only the version the operator saw may be replaced.
     * Superadmin only: it decides how much of what readers spend goes to authors.
     */
    async publishRule(actor: AdminActor, body: Record<string, unknown>) {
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
    /** One admin write. The caller has checked the idempotency key and audits the result. */
    async write(actor: AdminActor, _tenant: string | null, body: unknown) {
        requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', '请求内容必须是 JSON 对象。');
        enumValue((body as Record<string, unknown>).action, ['rules'] as const, 'action');
        return this.publishRule(actor, body as Record<string, unknown>);
    }
}
