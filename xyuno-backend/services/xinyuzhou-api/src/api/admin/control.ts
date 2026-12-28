import { ControlService, adminTenant } from '../../business/admin/control.js';
import type { ControlActor } from '../../business/ports/admin-control.js';
import { BusinessError, methodNotAllowed, requireValue } from '../../business/rules.js';
import { runSegments, when, type Segment } from '../route-table.js';
export interface AdminControlRequest {
    actor: ControlActor;
    method: string;
    path: string;
    url?: URL;
    body?: Record<string, unknown>;
    requestId?: unknown;
}
/** The request plus what the control table derives from it; `tenant` is set by the gate of the owning segment. */
interface ControlContext extends Required<Pick<AdminControlRequest, 'method' | 'path' | 'body'>>, Pick<AdminControlRequest, 'actor' | 'url' | 'requestId'> {
    parts: string[];
    tenant: string | null;
}
export class ControlController {
    private readonly segments: Segment<ControlContext>[];
    constructor(private readonly service: ControlService, onlineMigration = true) {
        this.segments = [
            {
                name: 'unowned',
                routes: [when(({ parts }) => !['capabilities', 'tasks', 'actions'].includes(parts[0]), () => undefined)],
            },
            {
                name: 'control',
                gate: async context => {
                    if (onlineMigration) await this.service.migrate();
                    context.tenant = adminTenant(context.actor, context.url?.searchParams.get('tenant_id') || context.body.tenant_id || null);
                },
                routes: [
                    when(({ parts, method }) => parts[0] === 'capabilities' && method === 'GET' && parts.length === 1, ({ tenant }) =>
                        this.service.listPolicies(tenant)),
                    when(({ parts }) => parts[0] === 'capabilities', ({ actor, tenant, method, path, parts, body, requestId }) => {
                        // Q13/D3 (T13-4): the method is judged before the key, so a wrong method is 405 whether or not a key was sent.
                        if (!((method === 'POST' && parts.length === 1) || (method === 'PATCH' && parts.length === 2))) methodNotAllowed(parts.length === 1 ? ['GET', 'POST'] : ['PATCH'], '能力配置使用新增或带 revision 的修改操作。');
                        requireValue(typeof requestId === 'string' && /^[a-zA-Z0-9_.:-]{8,160}$/.test(requestId), 'idempotency_key_required', '能力配置写操作需要 Idempotency-Key。');
                        return this.service.saveCapability({ actor, tenant, operation: method === 'POST' ? 'create' : 'update', id: parts[1], body, requestId, requestIdentity: { method, path } });
                    }),
                    when(({ method, parts }) => method !== 'GET' || parts.length !== 1, () => {
                        methodNotAllowed(['GET'], '任务和台账只读。');
                    }),
                    when(() => true, ({ parts, tenant, url }) => this.list(parts[0], tenant, url!.searchParams)),
                ],
            },
        ];
    }
    async handle({ actor, method, path, url, body = {}, requestId }: AdminControlRequest) {
        const parts = path.replace(/^\/admin\/v1(?=\/|$)/, '').replace(/\/$/, '').split('/').filter(Boolean);
        return runSegments(this.segments, { actor, method, path, url, body, requestId, parts, tenant: null });
    }
    // Legacy read endpoints require url; do not invent a default query object.
    private list(kind: string, tenant: string | null, search: URLSearchParams) {
        // Q13/D3 (PG15): an empty limit is 50; otherwise a decimal integer from 1 to 200, anything else is 400 instead of being clamped or parsed loosely.
        const rawLimit = search.get('limit');
        requireValue(!rawLimit || (/^\d{1,3}$/.test(rawLimit) && Number(rawLimit) >= 1 && Number(rawLimit) <= 200), 'invalid_pagination', '每页条数应为 1 至 200。');
        const limit = rawLimit ? Number(rawLimit) : 50;
        const offset = search.has('offset') ? Number(search.get('offset')) : undefined;
        requireValue(offset === undefined || (Number.isSafeInteger(offset) && offset >= 0), 'invalid_pagination', '分页位置必须是非负整数。');
        const sort = search.get('sort');
        const statuses = search.get('statuses') || '';
        const kinds = search.get('kinds') || '';
        const allowed = kind === 'tasks' ? ['queued','running','completed','failed','cancelled','expired','unknown'] : ['accepted','queued','running','unknown','completed','failed','cancelled','expired','skipped'];
        requireValue(!statuses || (statuses.length <= 200 && statuses.split(',').every(value => allowed.includes(value))), 'invalid_statuses', '状态筛选无效。');
        requireValue(!kinds || (kind === 'tasks' && kinds.length <= 512 && kinds.split(',').every(value => /^[a-z0-9_-]{1,64}$/i.test(value))), 'invalid_kinds', '任务类型筛选无效。');
        return kind === 'tasks' ? this.service.listTasks(tenant, search.get('status') || '', limit, offset, sort, statuses, kinds, search.get('with_filter_options') === '1') : this.service.listActions(tenant, search.get('action') || '', limit, offset, sort, statuses);
    }
}
