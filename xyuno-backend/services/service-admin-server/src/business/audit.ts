import type { AuditRepository, AuditScope } from '../ports/audit.js';
import type { Principal } from '../ports/bootstrap.js';
import { cleanInspectionRow, inspectionOffset } from './database-inspection.js';
import { ManagementFailure } from './errors.js';
// 用户 2026-12-28 决定（PG1）：审计详情每页统一为 10 条，旧 Python 为 50 条。
const detailPageSize = 10;
// 默认模式每个来源取最近 100 条后合并，再取前 100 条。
const recentLimit = 100;
export class AuditService {
    constructor(private readonly repository: AuditRepository) {}
    private console(actor: Principal) {
        if (!['superadmin', 'dealer'].includes(actor.role)) throw new ManagementFailure('forbidden', '设备不能调用管理接口。');
    }
    async read(actor: Principal, scope?: AuditScope, offset = 0) {
        this.console(actor);
        const items = await this.repository.sourceItems(actor.role === 'superadmin' ? undefined : actor.id, scope, scope ? offset + detailPageSize + 1 : recentLimit + 1);
        const identity = (id: string) => id.startsWith('access:') ? 'access:' + id.slice(7).padStart(20, '0') : id;
        const compare = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1;
        items.sort((a, b) => (b.created_at ? Date.parse(b.created_at) : 0) - (a.created_at ? Date.parse(a.created_at) : 0) || compare(identity(b.id), identity(a.id)) || compare(b.actor_id, a.actor_id));
        return scope ? { items: items.slice(offset, offset + detailPageSize), offset, has_more: items.length > offset + detailPageSize } : { items: items.slice(0, recentLimit), has_more: items.length > recentLimit };
    }
    async detail(actor: Principal, query: ReadonlyMap<string, string>) {
        this.console(actor);
        const kind = query.get('kind'), id = query.get('id') ?? '';
        if ((kind !== 'account' && kind !== 'device') || !id || [...id].length > 256) throw new ManagementFailure('invalid', '详情类型或 ID 不正确。');
        const scope: AuditScope = { kind, id }, row = await this.repository.detail(scope);
        if (!row || (actor.role !== 'superadmin' && (kind === 'account' ? row.id : row.dealer_id) !== actor.id)) throw new ManagementFailure('not_found', '资源不存在或不属于当前管理员。');
        return { kind, item: cleanInspectionRow(row), ...await this.read(actor, scope, inspectionOffset(query)) };
    }
}
