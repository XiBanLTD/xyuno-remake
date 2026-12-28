import {operationSortFields} from '@xinyuzhou/contracts/operation-sort';
import {readListSort,sortedPage} from '../list-sort.js';
import { randomBytes, createHash } from 'node:crypto';
import { fields, requireValue, revision } from '../rules.js';
import type { InvitationsUnit, InvitationActor, InvitationResponse, InvitationRow } from '../ports/invitations.js';

// Keep one database identity for both spellings, including historical 20-character codes.
function presentInvite(row: InvitationRow): InvitationRow {
    return row.policy_tenant_id === null ? row : { ...row, code: row.code.replace(/(.{4})(?=.)/g, '$1-') };
}

function tenantScope(actor: InvitationActor) {
    if (actor.role === 'superadmin') return null;
    requireValue(typeof actor.tenant_id === 'string' && actor.tenant_id, 'permission_denied', '运营账号缺少租户范围。', 'forbidden');
    return actor.tenant_id;
}

export class InvitationsService {
    constructor(private readonly unit: InvitationsUnit, private readonly appId: string) { }

    authorize(actor: InvitationActor) {
        requireValue(actor.role === 'superadmin' || (['dealer', 'admin'].includes(actor.role) && actor.registration_app_id === this.appId),
            'permission_denied', '仅超级管理员或注册应用所属代理商可管理内测邀请码。', 'forbidden');
    }

    async list(actor: InvitationActor, cursor: string, policy: string | null = null, q = '', status = '', limit = 50,rawSort?:string|null) {
        const order = readListSort('registration-invites',rawSort,cursor,operationSortFields['registration-invites']);
        requireValue(order || !cursor || /^[1-9]\d{0,17}$/.test(cursor), 'invalid_pagination', '分页位置无效。');
        requireValue(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_pagination', '每页条数须为 1 至 100 的整数。');
        if(order?.after) requireValue(/^[1-9]\d{0,17}$/.test(order.after.id),'invalid_pagination','分页位置无效。');
        const tenant = tenantScope(actor);
        if (policy !== null) {
            requireValue(policy.trim() && policy.length <= 120 && !policy.includes('\0'), 'invalid_invite_policy', '邀请规则无效。');
            requireValue(!tenant || policy === tenant || policy === '*', 'permission_denied', '只能查看可用范围内的邀请码。', 'forbidden');
        }
        const keyword = q.trim();
        requireValue(keyword.length <= 500 && !keyword.includes('\0'), 'invalid_query', '搜索内容最多 500 字，且不能包含空字符。');
        requireValue(!status || status.split(',').every(value => ['active','paused','used','deleted'].includes(value)), 'invalid_state', '邀请码状态无效。');
        const [{ rows, total }, policies] = await Promise.all([
            this.unit.repository.list(this.appId, cursor || null, tenant, { policy, keyword, status }, limit + 1,order),
            this.unit.repository.policies(tenant),
        ]);
        const page=sortedPage(rows,limit,order);
        return { items:page.items.map(presentInvite),total,next_cursor:page.next_cursor || '',policies };
    }

    async change(actor: InvitationActor, method: 'POST' | 'PATCH' | 'DELETE', path: string, id: string | undefined, body: unknown, requestId: unknown) {
        requireValue(typeof requestId === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(requestId), 'idempotency_key_required', '缺少操作标识，请刷新后重试。');
        const tenant = tenantScope(actor);
        fields(body, method === 'POST' ? ['count', 'policy_tenant_id', 'share_text'] :
            method === 'PATCH' ? ['revision', 'state', 'share_text'] : ['revision']);
        const { count, policy_tenant_id: policy, share_text: shareText, state } = body;
        if (shareText !== undefined)
            requireValue(typeof shareText === 'string' && shareText.length <= 500 && shareText.trim() && !shareText.includes('\0'),
                'invalid_share_text', '请填写最多 500 字的分享文案。');
        if (method === 'POST') {
            requireValue(typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= 100,
                'invalid_count', '每次可生成 1–100 个邀请码。');
            if (policy !== undefined) {
                requireValue(typeof policy === 'string' && policy.length <= 120 && policy.trim() && !policy.includes('\0'),
                    'invalid_invite_policy', '请选择邀请规则。');
                requireValue(!tenant || policy === tenant || policy === '*', 'permission_denied', '只能选择可用范围内的邀请规则。', 'forbidden');
            }
        } else if (method === 'PATCH' && (shareText === undefined || state !== undefined)) {
            requireValue(typeof state === 'string' && ['active', 'paused'].includes(state), 'invalid_state', '邀请码状态无效。');
        }
        // Preserve fingerprints of pre-migration operations whose response may have been lost.
        const payload = method === 'POST' ? (policy === undefined && shareText === undefined ? count : [count, policy, shareText])
            : (shareText === undefined ? [body.revision, state || null] : [body.revision, state || null, shareText]);
        const fingerprint = createHash('sha256').update(JSON.stringify([this.appId, method, path, payload])).digest('hex');
        return this.unit.transaction(async (repository) => {
            await repository.lockAction(this.unit.namespace + ':invite:' + actor.id + ':' + requestId);
            const previous = await repository.previous(actor.id, requestId);
            if (previous) {
                requireValue(previous.fingerprint === fingerprint, 'idempotency_conflict', '此操作标识已用于其他请求。', 'conflict');
                return previous.response;
            }
            let response: InvitationResponse;
            if (method === 'POST') {
                requireValue(typeof policy === 'string', 'invalid_invite_policy', '请选择邀请规则。');
                requireValue(await repository.policyEnabled(policy), 'invite_policy_unavailable', '邀请规则不存在或已停用，请重新选择。', 'conflict');
                const items = [];
                for (let i = 0; i < (count as number); i++) {
                    const code = randomBytes(10).toString('hex').toUpperCase();
                    items.push(presentInvite(await repository.create(code, this.appId, actor.id, policy, shareText)));
                }
                response = { items };
            } else {
                const row = await repository.lockInvite(id!, this.appId, tenant);
                requireValue(row, 'not_found', '邀请码不存在。', 'missing');
                revision(body, row.revision);
                requireValue(row.state !== 'deleted', 'invite_deleted', '邀请码已删除。', 'conflict');
                requireValue(method === 'DELETE' || !row.used_by, 'invite_used', '邀请码已使用，不能再修改。', 'conflict');
                response = presentInvite(await repository.update(row.id, { state: method === 'DELETE' ? 'deleted' : state as string | undefined, share_text: shareText }));
            }
            await repository.saveAction(actor.id, requestId, fingerprint, response);
            return response;
        });
    }
}
