import { ControlService, adminTenant } from '../../business/admin/control.js';
import type { ControlActor } from '../../business/ports/admin-control.js';
import { BusinessError, requireValue } from '../../business/rules.js';
export interface AdminControlRequest {
    actor: ControlActor;
    method: string;
    path: string;
    url?: URL;
    body?: Record<string, unknown>;
    requestId?: unknown;
}
export class ControlController {
    constructor(private readonly service: ControlService, private readonly onlineMigration = true) { }
    async handle({ actor, method, path, url, body = {}, requestId }: AdminControlRequest) {
        const parts = path.replace(/^\/admin\/v1(?=\/|$)/, '').replace(/\/$/, '').split('/').filter(Boolean);
        if (!['capabilities', 'tasks', 'actions'].includes(parts[0]))
            return undefined;
        if (this.onlineMigration) await this.service.migrate();
        const tenant = adminTenant(actor, url?.searchParams.get('tenant_id') || body.tenant_id || null);
        if (parts[0] === 'capabilities') {
            if (method === 'GET' && parts.length === 1)
                return this.service.listPolicies(tenant);
            requireValue(typeof requestId === 'string' && /^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId), 'idempotency_key_required', '能力配置写操作需要 Idempotency-Key。');
            requireValue((method === 'POST' && parts.length === 1) || (method === 'PATCH' && parts.length === 2), 'method_not_allowed', '能力配置使用新增或带 revision 的修改操作。', 'method_not_allowed');
            return this.service.saveCapability({ actor, tenant, operation: method === 'POST' ? 'create' : 'update', id: parts[1], body, requestId, requestIdentity: { method, path } });
        }
        if (method !== 'GET' || parts.length !== 1)
            throw new BusinessError('method_not_allowed', 'method_not_allowed', '任务和台账只读。');
        // Legacy read endpoints require url; do not invent a default query object.
        const search = url!.searchParams;
        const requested = Number(search.get('limit') || 50);
        requireValue(Number.isInteger(requested), 'invalid_pagination', '每页条数必须是整数。');
        const limit = Math.min(Math.max(requested, 1), 200);
        const offset = search.has('offset') ? Number(search.get('offset')) : undefined;
        requireValue(offset === undefined || (Number.isSafeInteger(offset) && offset >= 0), 'invalid_offset', '分页位置必须是非负整数。');
        const sort = search.get('sort');
        const statuses = search.get('statuses') || '';
        const kinds = search.get('kinds') || '';
        const allowed = parts[0] === 'tasks' ? ['queued','running','completed','failed','cancelled','expired','unknown'] : ['accepted','queued','running','unknown','completed','failed','cancelled','expired','skipped'];
        requireValue(!statuses || (statuses.length <= 200 && statuses.split(',').every(value => allowed.includes(value))), 'invalid_statuses', '状态筛选无效。');
        requireValue(!kinds || (parts[0] === 'tasks' && kinds.length <= 512 && kinds.split(',').every(value => /^[a-z0-9_-]{1,64}$/i.test(value))), 'invalid_kinds', '任务类型筛选无效。');
        return parts[0] === 'tasks' ? this.service.listTasks(tenant, search.get('status') || '', limit, offset, sort, statuses, kinds, search.get('with_filter_options') === '1') : this.service.listActions(tenant, search.get('action') || '', limit, offset, sort, statuses);
    }
}
