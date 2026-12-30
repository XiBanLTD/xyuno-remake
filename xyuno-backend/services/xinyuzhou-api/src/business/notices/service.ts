import { createHash } from 'node:crypto';
import { fields, requireValue, text } from '../rules.js';
import { enumValue, id as newId, positive } from '../product/values.js';
import type { AdminActor } from '../ports/product-operations-admin.js';
import type { NoticeAccount, NoticeEvidence, NoticePayload, NoticeRepository, NoticeReward, NoticeRewards } from '../ports/notices.js';
export const noticePermission = 'product.notice.send';
const POINTS_MAX = 1_000_000;
/** A superadmin always may; another operator needs the permission granted to their identity (K10). */
export function maySendNotices(actor: { role: string; permissions?: unknown; capabilities?: unknown }): boolean {
    return actor.role === 'superadmin' || [actor.permissions, actor.capabilities].some(grants => Array.isArray(grants) && grants.includes(noticePermission));
}
function requireSender(actor: AdminActor) { requireValue(maySendNotices(actor), 'permission_denied', '没有发送系统通知的权限。', 'forbidden'); }
/** One operator reaches one tenant. A tenant operator is bound to theirs; a superadmin names the tenant. */
function tenantOf(actor: AdminActor, scope: string | null, named: unknown) {
    const requested = typeof named === 'string' && named ? text(named, 'tenant_id', 160) : null;
    if (scope) { requireValue(requested === null || requested === scope, 'permission_denied', '只能向本租户发送通知。', 'forbidden'); return scope; }
    return requested;
}
const label = (reward: NoticeReward, evidence: Pick<NoticeEvidence, 'points' | 'plan'>) =>
    reward === 'general' ? `永久通用电量 × ${evidence.points}` : reward === 'timed_general' ? `限时通用电量 × ${evidence.points}`
        : reward === 'membership' ? `${evidence.plan!.name} · ${evidence.plan!.days} 天` : '';
const digest = (ids: string[]) => createHash('sha256').update(JSON.stringify([...ids].sort())).digest('hex');
/** System notices: what an operator sends and what a player claims (batch 4, G3). */
export class Notices {
    constructor(private readonly repository: NoticeRepository, private readonly rewards: NoticeRewards) { }
    /** The send page: who can be reached, the tiers a membership gift may use, and what was sent before. With `q` it only searches accounts. */
    async options(actor: AdminActor, scope: string | null, query: { tenant_id?: string | null; q?: string | null }) {
        requireSender(actor);
        const tenants = scope ? [] : await this.repository.tenants();
        const tenant = tenantOf(actor, scope, query.tenant_id) ?? tenants[0]?.id ?? null;
        requireValue(tenant, 'not_found', '没有可以发送通知的租户。', 'missing');
        const q = text((query.q ?? '').trim(), 'UID 或昵称', 120);
        if (q) return { tenant_id: tenant, items: await this.repository.search(tenant, q) };
        const { tiers, timedLimit } = await this.rewards.benefits();
        return { tenant_id: tenant, tenants, total: await this.repository.activeCount(tenant), tiers, timed_limit: timedLimit, history: await this.repository.history(tenant) };
    }
    /**
     * Without a reward the notice goes out in this transaction, once the head count matches what the operator confirmed. With a reward the batch
     * is only recorded; the case archive hands it to a work order and the recipients hear nothing until that order is approved.
     */
    async send(actor: AdminActor, scope: string | null, body: unknown) {
        requireSender(actor);
        fields(body, ['tenant_id', 'title', 'text', 'all', 'ids', 'expected', 'reward', 'points', 'sku', 'days', 'deadline']);
        const tenant = tenantOf(actor, scope, body.tenant_id);
        requireValue(tenant, 'tenant_required', '请指定要发送的租户。');
        const payload: NoticePayload = { title: text(body.title, '标题', 80, true).trim(), text: text(body.text, '正文', 1500, true).trim(), reward: enumValue(body.reward, ['none', 'general', 'timed_general', 'membership'] as const, 'reward'), label: '' };
        const ids = body.ids;
        requireValue(Array.isArray(ids) && (body.all === true ? ids.length === 0 : body.all === false && ids.length > 0 && ids.length <= 500 && new Set(ids).size === ids.length
            && ids.every(value => typeof value === 'string' && value.length > 0 && value.length <= 160)), 'invalid_audience', '请选择有效账号或全部账号。');
        requireValue(typeof body.expected === 'number' && Number.isSafeInteger(body.expected) && body.expected > 0, 'invalid_audience', '请先确认可发送人数。');
        const evidence: NoticeEvidence = { audience: body.all ? 'all' : 'ids', ids: ids as string[], expected: body.expected };
        const reward = payload.reward, rewards = reward === 'none' ? undefined : await this.rewards.benefits();
        if (reward === 'membership') {
            const days = positive(body.days, '会员天数', 3660), tier = rewards!.tiers.find(t => t.id === body.sku);
            requireValue(tier, 'invalid_tier', '请选择可用会员档位。');
            evidence.plan = payload.plan = { id: tier.id, name: tier.name, days };
        }
        else if (reward !== 'none') {
            evidence.points = payload.points = positive(body.points, '电量', POINTS_MAX);
            requireValue(reward !== 'timed_general' || evidence.points <= rewards!.timedLimit, 'invalid_amount', '超出限时电量上限。');
        }
        payload.label = label(reward, evidence);
        if (body.deadline !== undefined && body.deadline !== null) {
            requireValue(reward !== 'none' && typeof body.deadline === 'string' && Date.parse(body.deadline) > Date.now(), 'invalid_deadline', '领取截止时间须晚于当前时间。');
            evidence.deadline = payload.deadline = new Date(body.deadline as string).toISOString();
        }
        const batch = newId('notice');
        const present = await this.repository.audience(tenant, body.all === true, ids as string[]);
        const matches = present.length > 0 && present.length === body.expected && (body.all === true || present.length === ids.length);
        requireValue(matches, 'audience_changed', '可发送人数已变化，请刷新再确认。', 'conflict');
        if (reward !== 'none') {
            await this.repository.insertBatch({ id: batch, tenant_id: tenant, account_id: actor.id, title: payload.title, text: payload.text, reward, evidence, status: 'pending', sent_count: 0 });
            return { id: batch, status: 'pending', total: present.length, ids_digest: digest(present) };
        }
        const written = await this.repository.writeEvents(batch, tenant, body.all === true, ids as string[], payload);
        requireValue(written === body.expected, 'audience_changed', '可发送人数已变化，请刷新再确认。', 'conflict');
        await this.repository.insertBatch({ id: batch, tenant_id: tenant, account_id: actor.id, title: payload.title, text: payload.text, reward, evidence, status: 'sent', sent_count: written });
        return { id: batch, status: 'sent', total: written };
    }
    /** The work order's decision on a reward batch. It sends the notice or drops it, once; a repeat returns what was decided. */
    async decide(actor: AdminActor, scope: string | null, batchId: string, body: unknown) {
        fields(body, ['conclusion', 'reason', 'work_order_revision']);
        const conclusion = enumValue(body.conclusion, ['approved', 'rejected'] as const, 'conclusion');
        const reason = text(typeof body.reason === 'string' ? body.reason.trim() : body.reason ?? '', '结论说明', 2000, conclusion === 'rejected');
        requireValue(typeof body.work_order_revision === 'number' && Number.isSafeInteger(body.work_order_revision) && body.work_order_revision > 0, 'revision_required', '审批版本无效。');
        const batch = await this.repository.lockBatch(text(batchId, 'id', 160, true));
        // An operator limited to a tenant sees only that tenant's batches; anything else is simply not there.
        requireValue(batch && (scope === null || batch.tenant_id === scope) && batch.reward !== 'none', 'not_found', '通知批次不存在。', 'missing');
        if (batch.status !== 'pending') {
            requireValue(batch.conclusion === conclusion && batch.reason === reason && batch.reviewed_by === actor.id, 'idempotency_conflict', '该通知批次已有不同的结论。', 'conflict');
            return { id: batch.id, status: batch.status, sent_count: batch.sent_count, replay: true };
        }
        if (conclusion === 'rejected') {
            await this.repository.decide(batch.id, 'rejected', reason, actor.id, 0);
            return { id: batch.id, status: 'rejected', sent_count: 0 };
        }
        const { evidence } = batch, all = evidence.audience === 'all';
        const present = await this.repository.audience(batch.tenant_id, all, evidence.ids);
        requireValue(present.length === evidence.expected, 'audience_changed', '可发送人数已变化，请驳回后重新申请。', 'conflict');
        const payload: NoticePayload = { title: batch.title, text: batch.text, reward: batch.reward, label: label(batch.reward, evidence), ...(evidence.points ? { points: evidence.points } : {}), ...(evidence.plan ? { plan: evidence.plan } : {}), ...(evidence.deadline ? { deadline: evidence.deadline } : {}) };
        const written = await this.repository.writeEvents(batch.id, batch.tenant_id, all, evidence.ids, payload);
        requireValue(written === evidence.expected, 'audience_changed', '可发送人数已变化，请驳回后重新申请。', 'conflict');
        await this.repository.decide(batch.id, 'approved', reason, actor.id, written);
        return { id: batch.id, status: 'approved', sent_count: written };
    }
    /** A player takes the reward of a notice. The ledger and the claim record commit together; the claim is keyed by the notice, so it is paid once. */
    async claim(account: NoticeAccount, body: unknown) {
        fields(body, ['id']);
        requireValue(typeof body.id === 'string' && body.id.length > 0 && body.id.length <= 160, 'invalid_notice', '消息编号无效。');
        requireValue(await this.repository.lockAccount(account.id) === 'active', 'permission_denied', '当前账号不可领取。', 'forbidden');
        const notice = await this.repository.lockNotice(account.id, body.id);
        const payload = notice?.payload;
        requireValue(notice && payload && ['membership', 'general', 'timed_general'].includes(payload.reward), 'notice_unavailable', '没有可领取的奖励。', 'missing');
        const done = await this.repository.claimOf(notice.seq);
        if (done) return { claimed_at: done.claimed_at, replay: true };
        requireValue(!payload.deadline || Date.parse(payload.deadline) > Date.now(), 'notice_expired', '已超过领取截止时间。', 'conflict');
        const operation = 'notice:' + notice.seq;
        if (payload.reward === 'membership')
            await this.repository.giftMembership({ id: 'entitlement_' + newId('gift').slice(5).replaceAll('-', ''), account: account.id, key: operation, tier: payload.plan!.id, days: payload.plan!.days,
                config: { days: payload.plan!.days, label: payload.plan!.name, source: 'notice', gift_id: body.id } });
        else if (payload.reward === 'general')
            await this.rewards.credit(account, operation, payload.points!);
        else
            await this.rewards.grantTimed(account, operation, payload.points!);
        const claimed = await this.repository.recordClaim(notice.seq, account.id, operation, payload.reward);
        return { claimed_at: claimed.claimed_at };
    }
}
