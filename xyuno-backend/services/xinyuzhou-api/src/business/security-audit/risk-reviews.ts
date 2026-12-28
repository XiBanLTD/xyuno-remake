import { fields, requireValue, text } from '../rules.js';
import type { RiskReviewInput, RiskReviewStore } from '../ports/risk-reviews.js';
type Actor = {
    id: string;
    role: string;
    tenant_id?: string | null;
    permissions?: unknown;
    capabilities?: unknown;
};
export function mayReviewSafetyRisk(actor: Actor) {
    return actor.role === 'superadmin' || ['dealer', 'reviewer'].includes(actor.role) &&
        !!actor.tenant_id && [actor.permissions, actor.capabilities].some(value =>
            Array.isArray(value) && value.includes('product.security-risk.review'));
}
export class RiskReviews {
    constructor(private readonly store: RiskReviewStore) { }
    private scope(actor: Actor) {
        requireValue(mayReviewSafetyRisk(actor), 'permission_denied', '没有安全风险复核权限。', 'forbidden');
        return actor.role === 'superadmin' ? null : actor.tenant_id!;
    }
    open(input: RiskReviewInput) { return this.store.open(input); }
    async list(actor: Actor, query: {tenant_id?:string|null;account_id?:string|null;page?:string|null;audit_record_id?:string|null}) {
        const scope = this.scope(actor), tenant = query.tenant_id?.trim() || null, account = query.account_id?.trim() || null, page = Number(query.page ?? 1);
        const auditRecord = query.audit_record_id?.trim();
        requireValue(query.audit_record_id==null || !!auditRecord, 'invalid_audit_record', '审核记录标识不能为空。');
        requireValue(Number.isSafeInteger(page) && page > 0 && page <= 100000, 'invalid_pagination', '分页参数无效。');
        requireValue(!scope || !tenant || scope === tenant, 'permission_denied', '不能访问其他租户。', 'forbidden');
        const items = await this.store.list(scope ?? tenant, account, page, auditRecord);
        return { items, page, page_size: 25, summary: await this.store.summary(scope ?? tenant, account, auditRecord) };
    }
    async detail(actor: Actor, id: string) { const row = await this.store.get(id, this.scope(actor)); requireValue(row, 'not_found', '风险复核工单不存在。', 'missing'); return { ...row, counts_as_user_violation: row.state === 'confirmed' && row.direction === 'input' && row.evidence?.input_attribution === 'current_user' }; }
    async decide(actor: Actor, id: string, body: unknown) {
        const scope = this.scope(actor);
        fields(body, ['revision', 'conclusion', 'reason']);
        requireValue(Number.isSafeInteger(body.revision) && Number(body.revision) >= 0, 'revision_required', '缺少有效版本。');
        requireValue(body.conclusion === 'confirmed' || body.conclusion === 'dismissed', 'invalid_conclusion', '复核结论无效。');
        requireValue(typeof body.reason === 'string' && body.reason.trim().length > 0 && body.reason.length <= 2000, 'reason_required', '请填写复核理由。');
        const row = await this.store.decide(id, scope, body.revision as number, body.conclusion, body.reason.trim(), actor.id);
        requireValue(row, 'revision_conflict', '工单已处理或版本已改变，请刷新。', 'conflict');
        return this.detail(actor, id);
    }
    async appeal(actor:Actor,id:string,body:unknown) {
        const scope=this.scope(actor);
        fields(body,['revision','support_case_id']);
        const ticket=text(body.support_case_id,'support_case_id',160,true);
        requireValue(/^ticket_[a-zA-Z0-9-]+$/.test(ticket),'invalid_support_case','请提供有效客服案卷编号。');
        requireValue(Number.isSafeInteger(body.revision) && Number(body.revision)>=0,'revision_required','缺少有效版本。');
        const result=await this.store.appeal?.(id,scope,Number(body.revision),ticket,actor.id);
        requireValue(result && result!=='missing','not_found','未找到同一用户的复核工单及客服案卷。','missing');
        requireValue(result==='accepted','revision_conflict','复核工单当前无法关联申诉，请刷新。','conflict');
        return this.detail(actor,id);
    }
}
