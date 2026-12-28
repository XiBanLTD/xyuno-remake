import type { DatabaseInspectionRepository } from '../ports/database-inspection.js';
import type { Principal } from '../ports/bootstrap.js';
import { inspectionTables } from './inspection-tables.js';
import { ManagementFailure } from './errors.js';
import { listSort } from './list-sort.js';
const jsonColumns = new Set(['config', 'overrides', 'fields', 'data', 'profile', 'application_binding', 'state']);
const textColumns = new Set(['instructions', 'session_prompt', 'summary', 'user_text', 'assistant_text']);
const privateKey = /(^sk$|password|secret|token|signature|digest|ciphertext|fingerprint|license|credential|authorization|accesskey|apikey|appkey|issuedsk)/i;
export function safeInspectionValue(value: unknown): unknown {
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Uint8Array) return '[隐藏]';
    if (Array.isArray(value)) return value.map(safeInspectionValue);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, privateKey.test(key.replace(/[^a-zA-Z0-9]/g, '')) ? '[隐藏]' : safeInspectionValue(item)]));
    return value;
}
export function cleanInspectionRow(row: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(row).map(([key, original]) => {
        let value = original;
        if (jsonColumns.has(key) && typeof value === 'string') {
            try { value = JSON.parse(value); } catch { value = '[无法解析的配置已隐藏]'; }
        }
        return [key, safeInspectionValue(value)];
    }));
}
export function inspectionOffset(query: ReadonlyMap<string, string>) {
    const value = query.get('offset') ?? '0';
    if (!/^\s*[+-]?\d+\s*$/.test(value) || Number(value) < 0 || Number(value) > 1000000)
        throw new ManagementFailure('invalid', '分页位置不正确。');
    return Number(value);
}
export class DatabaseInspectionService {
    constructor(private readonly repository: DatabaseInspectionRepository) {}
    async read(actor: Principal, query: ReadonlyMap<string, string>) {
        if (!['superadmin', 'dealer'].includes(actor.role)) throw new ManagementFailure('forbidden', '设备不能调用管理接口。');
        if (actor.role !== 'superadmin') throw new ManagementFailure('forbidden', '只有超级管理员可以检查数据库。');
        const store = query.get('store') ?? 'platform';
        if (store !== 'platform' && store !== 'upstream') throw new ManagementFailure('invalid', '数据库不正确。');
        return this.repository.read(store, async session => {
            const catalog = [];
            for (const [id, spec] of Object.entries(inspectionTables[store]!)) {
                if (await session.exists(id)) {
                    const columns = spec[1].split(' ');
                    const sortable = columns.filter(c => !jsonColumns.has(c) && !textColumns.has(c) && !privateKey.test(c));
                    catalog.push({ id, sortable, name: spec[0], columns, filters: columns.filter(c => !jsonColumns.has(c) && !textColumns.has(c)), detail: spec[3] });
                }
            }
            const table = query.get('table') ?? '';
            if (!table) return { store, tables: catalog };
            const spec = catalog.find(item => item.id === table);
            if (!spec) throw new ManagementFailure('invalid', '此表不允许浏览或尚未建立。');
            const field = query.get('field') ?? '', value = query.get('value') ?? '';
            if ((field && !spec.filters.includes(field)) || [...value].length > 200 || (value && !field)) throw new ManagementFailure('invalid', '筛选字段或内容不正确。');
            // Q14: keyword search over the table's filterable columns (literal, case-insensitive), combined with the field filter.
            // The count and the paging below are computed on the same condition. JSON and long-text columns are never searched.
            const keyword = query.get('q') ?? '';
            if ([...keyword].length > 200 || keyword.includes('\0')) throw new ManagementFailure('invalid', '搜索内容不正确。');
            const search = keyword ? { fields: spec.filters.filter(c => !privateKey.test(c.replace(/[^a-zA-Z0-9]/g, ''))), value: keyword } : undefined;
            const offset = inspectionOffset(query);
            const limit = Number(query.get('limit') ?? 50);
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new ManagementFailure('invalid', '每页条数必须在 1–50 之间。');
            const sort = listSort(query.get('sort'), spec.sortable);
            const { rows, total } = await session.page({ ...(sort && {sort}), id: table, columns: spec.columns, order: inspectionTables[store]![table]![2].split(' ') }, { field, value, ...(search && { search }) }, offset, limit + 1, query.has('limit'));
            return { ...spec, store, items: rows.slice(0, limit).map(cleanInspectionRow), offset, page_size: limit, ...(total !== undefined && { total }), has_more: rows.length > limit };
        });
    }
}
