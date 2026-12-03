import type { Principal } from '../ports/bootstrap.js';
import type { CatalogConfiguration, CatalogRepository, SnapshotRepository } from '../ports/catalog.js';
import { ManagementFailure } from './errors.js';
function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new ManagementFailure('invalid', '请求格式不正确。');
    return value as Record<string, unknown>;
}
function strings(value: unknown): string[] { if (!Array.isArray(value) || value.some(v => typeof v !== 'string'))
    throw new ManagementFailure('invalid', '请求格式不正确。'); return value as string[]; }
// Python's iteration accepts strings and dictionary keys as well as lists.
// Preserve that behavior for old cached accessible_sns instead of adding validation.
function accessibleValues(value: unknown): unknown[] {
    if (Array.isArray(value))
        return value;
    if (typeof value === 'string')
        return [...value];
    if (value !== null && typeof value === 'object')
        return Object.keys(value);
    throw new ManagementFailure('invalid', '请求格式不正确。');
}
export class CatalogService {
    private readonly sns: string[];
    constructor(private readonly repository: CatalogRepository, private readonly snapshots: SnapshotRepository, private readonly configuration: CatalogConfiguration) { this.sns = [...new Set(configuration.configuredSns)]; }
    validateSn(sn: string) { if (!this.sns.includes(sn))
        throw new ManagementFailure('not_found', '该 SN 不在当前 keys 的管理范围内。'); return sn; }
    async licenses(actor: Principal) {
        const sns = actor.role === 'superadmin' ? this.sns : [...new Set((await this.repository.owners(actor.id)).map(r => r.sn))].filter(sn => this.sns.includes(sn)).sort();
        const items: Record<string, unknown>[] = [], times: string[] = [];
        for (const sn of sns) {
            const cached = await this.snapshots.get('license', sn);
            if (cached) {
                items.push({ ...cached.data, checked_at: cached.checked_at });
                times.push(cached.checked_at);
            }
            else
                items.push({ sn, status: 'unknown', biz_status: 'unknown', binding_matches: null });
        }
        return { items, checked_at: times.length ? times.sort()[0] : null, source: 'database', complete: times.length === sns.length };
    }
    private async cachedApp(sn: string, code: string) {
        const cached = await this.snapshots.get('app', sn + ':' + code), pending = await this.repository.draft(sn, code);
        return { data: { ...(cached ? cached.data : { ai_app_code: code, name: '尚未从上游同步' }), ...(pending?.fields ?? {}) }, draft: pending, checked_at: cached?.checked_at ?? null, source: 'database' };
    }
    async app(actor: Principal, sn: string, code: string) {
        this.validateSn(sn);
        if (actor.role !== 'superadmin' && !(await this.repository.owners(actor.id)).some(r => r.sn === sn && r.code === code))
            throw new ManagementFailure('not_found', '应用不存在或不属于当前账号。');
        if (!await this.snapshots.get('app', sn + ':' + code) && code !== this.configuration.defaultAppCode && !(await this.repository.owners(actor.role === 'superadmin' ? undefined : actor.id)).some(r => r.sn === sn && r.code === code))
            throw new ManagementFailure('not_found', '数据库中没有此应用，请先同步上游。');
        return this.cachedApp(sn, code);
    }
    async apps(actor: Principal, sn?: string) {
        if (sn !== undefined)
            this.validateSn(sn); // Legacy query validates SN but does not filter the catalog.
        const saved = await this.snapshots.get('catalog', 'all');
        const base = saved?.data ?? { items: [], complete: false, queried_sn_count: 0 };
        if (!('complete' in base) || (actor.role === 'superadmin' && !('queried_sn_count' in base)))
            throw new ManagementFailure('invalid', '请求格式不正确。');
        const owned = await this.repository.owners(actor.role === 'superadmin' ? undefined : actor.id), grouped = new Map<string, Record<string, unknown>>();
        if (actor.role === 'superadmin') {
            if (!Array.isArray(base.items))
                throw new ManagementFailure('invalid', '请求格式不正确。');
            for (const item of base.items) {
                const row = record(item);
                if (!('ai_app_code' in row))
                    throw new ManagementFailure('invalid', '请求格式不正确。');
                grouped.set(String(row.ai_app_code), { ...row });
            }
            const defaultCode = this.configuration.defaultAppCode;
            if (defaultCode && !grouped.has(defaultCode))
                grouped.set(defaultCode, { ai_app_code: defaultCode, accessible_sns: [] });
            for (const row of owned)
                if (!grouped.has(row.code))
                    grouped.set(row.code, { ai_app_code: row.code, accessible_sns: [row.sn] });
            for (const [code, row] of grouped) {
                row.configured_sns = code === defaultCode ? [...this.sns] : [...new Set(owned.filter(o => o.code === code).map(o => o.sn))].sort();
                row.accessible_sns = accessibleValues('accessible_sns' in row ? row.accessible_sns : []).filter(sn => { if (sn !== null && typeof sn === 'object')
                    throw new ManagementFailure('invalid', '请求格式不正确。'); return typeof sn === 'string' && this.sns.includes(sn); });
            }
        }
        else {
            // Dict comprehension in Python keeps the last row for duplicate APP codes.
            for (const row of owned)
                if (this.sns.includes(row.sn))
                    grouped.set(row.code, { ai_app_code: row.code, configured_sns: [row.sn], accessible_sns: [row.sn] });
        }
        for (const [code, row] of grouped) {
            const configured = strings(row.configured_sns), accessible = strings(row.accessible_sns), first = (configured.length ? configured : accessible)[0];
            if (first) {
                const details = await this.cachedApp(first, code);
                Object.assign(row, details.data);
                row.sync_state = details.draft?.state ?? (details.checked_at ? 'cached' : 'missing');
                row.draft_revision = details.draft?.revision ?? 0;
            }
            row.configured_device_count = strings(row.configured_sns).length;
            row.accessible_device_count = strings(row.accessible_sns).length;
        }
        return { items: [...grouped.values()], complete: base.complete, source: 'database', configured_sn_count: (await this.licenses(actor)).items.length, queried_sn_count: actor.role === 'superadmin' ? base.queried_sn_count : new Set(owned.map(r => r.sn)).size, checked_at: saved?.checked_at ?? null };
    }
}
