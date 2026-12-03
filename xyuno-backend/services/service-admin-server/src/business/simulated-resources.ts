import type { Principal } from '../ports/bootstrap.js';
import { ManagementFailure } from './errors.js';

export interface SimulatedResources {
    kind: 'SIMULATED';
    seed: string;
    voices: { code: string; name: string; model: string; creator_id: string; shared: boolean }[];
    bindings: { id: string; kind: string; status: string; tenant_id: string; device_id: string; voice: string;
        binding_status: string; message: string; operations: unknown[] }[];
}
function page<T>(rows: T[], query: ReadonlyMap<string, string>) {
    if (!query.has('limit') && !query.has('offset')) return { rows, metadata: {} };
    const limit = Number(query.get('limit') ?? 20), offset = Number(query.get('offset') ?? 0);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000)
        throw new ManagementFailure('invalid', '分页参数不正确。');
    return { rows: rows.slice(offset, offset + limit), metadata: { total: rows.length, offset, page_size: limit, has_more: offset + limit < rows.length } };
}
/** Explicitly simulated, read-only lists; no execution or upstream capability is installed. */
export class SimulatedResourceReads {
    readonly sourceScope;
    constructor(private readonly data: SimulatedResources) {
        this.sourceScope = { source: 'SIMULATED', seed: data.seed, readonly: true, note: '生成的本地样例，不代表真实资源或实测性能。' };
    }
    async voices(actor: Principal, query: ReadonlyMap<string, string>) {
        if (!['superadmin', 'dealer'].includes(actor.role)) throw new ManagementFailure('forbidden', '设备不能调用管理接口。');
        if (query.get('job_id')) throw new ManagementFailure('not_found', '音色注册记录不存在。');
        const q = (query.get('q') ?? '').toLowerCase();
        const visible = this.data.voices.filter(row => (actor.role === 'superadmin' || row.shared || row.creator_id === actor.id) &&
            (!q || `${row.code} ${row.name} ${row.model}`.toLowerCase().includes(q)));
        const result = page(visible, query);
        return { voices: result.rows.map(row => ({ ...row, can_delete: false, delete_reason: '模拟只读目录不执行删除。' })),
            jobs: [], deletions: [], cloning_enabled: false, upload_enabled: false,
            preview: { allowed: false, message: '模拟只读目录不执行试听。' },
            ...result.metadata, source_scope: this.sourceScope };
    }
    async bindings(actor: Principal, query: ReadonlyMap<string, string>) {
        if (actor.role !== 'superadmin') throw new ManagementFailure('forbidden', '只有超级管理员可以核对上游未知操作。');
        const id = query.get('job_id'), q = (query.get('q') ?? '').toLowerCase();
        let rows = this.data.bindings.filter(row => id ? row.id === id : row.status === 'pending_reconcile');
        if (id && !rows.length) throw new ManagementFailure('not_found', '绑定任务不存在。');
        rows = rows.filter(row => (!q || `${row.id} ${row.voice} ${row.message}`.toLowerCase().includes(q)) &&
            (!query.get('status') || row.status === query.get('status')));
        const result = page(rows, query);
        return { items: result.rows, ...result.metadata, source_scope: this.sourceScope };
    }
}
