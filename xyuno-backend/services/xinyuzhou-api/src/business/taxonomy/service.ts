import { createHash, randomUUID } from 'node:crypto';
import { fields, methodNotAllowed, requireValue, revision, text } from '../rules.js';
import type { TaxonomyQuery, TaxonomyRepository, TaxonomyScope, TaxonomyTerm } from '../ports/taxonomy.js';

export type TaxonomyActor = { id: string; role: string; tenant_id?: string | null };
const termFields = ['kind', 'name', 'aliases', 'scope', 'create_visible', 'discover_visible', 'create_order', 'discover_order', 'enabled'];
function canonical(value: unknown): string {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') {
        const row = value as Record<string, unknown>;
        return '{' + Object.keys(row).sort().map(key => JSON.stringify(key) + ':' + canonical(row[key])).join(',') + '}';
    }
    return JSON.stringify(value);
}
function overlaps(a: TaxonomyScope, b: TaxonomyScope) { return a === 'all' || b === 'all' || a === b; }
function termContent(body: Record<string, unknown>): Pick<TaxonomyTerm, 'kind' | 'name' | 'aliases' | 'scope' | 'create_visible' | 'discover_visible' | 'create_order' | 'discover_order' | 'enabled'> {
    requireValue(body.kind === 'category' || body.kind === 'tag', 'invalid_kind', '词条类型无效。');
    requireValue(body.scope === 'character' || body.scope === 'story' || body.scope === 'all', 'invalid_scope', '适用作品类型无效。');
    requireValue(body.kind !== 'category' || body.scope === 'character', 'invalid_scope', '世界观分类仅适用于角色作品。');
    const maxLength = body.kind === 'category' ? 30 : 50;
    const name = text(body.name, '名称', maxLength, true).trim();
    requireValue(Array.isArray(body.aliases) && body.aliases.length <= 64, 'invalid_aliases', '别名须为不超过 64 项的列表。');
    const aliases = [...new Set(body.aliases.map(value => text(value, '别名', maxLength, true).trim()))].filter(value => value !== name);
    for (const field of ['create_visible', 'discover_visible', 'enabled']) requireValue(typeof body[field] === 'boolean', 'invalid_field', `${field} 须为布尔值。`);
    for (const field of ['create_order', 'discover_order']) requireValue(typeof body[field] === 'number' && Number.isSafeInteger(body[field]) && Number(body[field]) >= 0 && Number(body[field]) <= 1000000, 'invalid_order', '排序须为 0 至 1000000 的整数。');
    return { kind: body.kind, name, aliases, scope: body.scope, create_visible: body.create_visible as boolean, discover_visible: body.discover_visible as boolean, create_order: body.create_order as number, discover_order: body.discover_order as number, enabled: body.enabled as boolean };
}
export class TaxonomyService {
    constructor(private readonly repository: TaxonomyRepository, private readonly now = () => new Date().toISOString(), private readonly id = () => randomUUID()) {}
    async list(query: TaxonomyQuery = {}) {
        requireValue(!query.kind || ['category', 'tag'].includes(query.kind), 'invalid_kind', '词条类型无效。');
        requireValue(!query.scope || ['character', 'story', 'all'].includes(query.scope), 'invalid_scope', '适用作品类型无效。');
        requireValue(!query.surface || ['create', 'discover'].includes(query.surface), 'invalid_surface', '展示位置无效。');
        return this.repository.transaction(false, async store => {
            const items = (await store.list()).filter(row => (!query.kind || row.kind === query.kind) && (!query.scope || query.scope === 'all' || overlaps(row.scope, query.scope)) && (query.include_disabled || row.enabled) && (!query.surface || row[`${query.surface}_visible`]))
                .sort((a, b) => (query.surface === 'discover' ? a.discover_order - b.discover_order : a.create_order - b.create_order) || a.id.localeCompare(b.id));
            return { items, total: items.length };
        });
    }
    async read(actor: TaxonomyActor, id: string | undefined, query: ReadonlyMap<string, string> = new Map()) {
        requireValue(['superadmin', 'admin', 'dealer'].includes(actor.role), 'permission_denied', '当前身份无权读取作品词库。', 'forbidden');
        const found = await this.list({ kind: query.get('kind') as TaxonomyQuery['kind'], scope: query.get('scope') as TaxonomyQuery['scope'], surface: query.get('surface') as TaxonomyQuery['surface'], include_disabled: query.get('include_disabled') !== 'false' });
        if (id) { const row = found.items.find(row => row.id === id); requireValue(row, 'not_found', '词条不存在。', 'missing'); return row; }
        return { ...found, can_write: actor.role === 'superadmin' };
    }
    async forClient(query: TaxonomyQuery = {}) { return this.list({ ...query, include_disabled: false }); }
    async save(actor: TaxonomyActor, input: unknown, key: unknown, id?: string) {
        requireValue(actor.role === 'superadmin', 'permission_denied', '平台作品词库仅允许平台管理员修改。', 'forbidden');
        requireValue(typeof key === 'string' && /^[A-Za-z0-9_.:-]{8,160}$/.test(key), 'idempotency_key_required', '写操作需要 Idempotency-Key。');
        fields(input, id ? [...termFields, 'revision'] : termFields);
        const content = termContent(input);
        const fingerprint = createHash('sha256').update(canonical({ id: id ?? null, input })).digest('hex');
        return this.repository.transaction(true, async store => {
            const operation = await store.operation(actor.id, key);
            if (operation) { requireValue(operation.fingerprint === fingerprint, 'idempotency_conflict', '同一请求标识对应的内容已改变。', 'conflict'); return operation.result; }
            const before = id ? await store.get(id) : undefined;
            if (id) { requireValue(before, 'not_found', '词条不存在。', 'missing'); revision(input, before.revision); requireValue(before.kind === content.kind, 'immutable_kind', '词条类型不可修改。'); }
            // Old strings remain reserved so historical works never resolve to another identity.
            const aliases = [...new Set([...content.aliases, ...(before?.aliases ?? []), ...(before && before.name !== content.name ? [before.name] : [])])].filter(value => value !== content.name);
            requireValue(aliases.length <= 64, 'invalid_aliases', '累计别名超过 64 项。');
            const names = new Set([content.name, ...aliases].map(value => value.toLocaleLowerCase()));
            const scopeHistory = [...new Set([...(before?.scope_history ?? []), ...(before ? [before.scope] : []), content.scope])];
            for (const other of await store.list()) if (other.id !== id && other.kind === content.kind && [other.scope, ...(other.scope_history ?? [])].some(used => scopeHistory.some(own => overlaps(used, own)))) {
                requireValue(![other.name, ...other.aliases].some(value => names.has(value.toLocaleLowerCase())), 'taxonomy_name_conflict', '名称或别名已由相同适用范围的其他词条使用。', 'conflict');
            }
            const now = this.now();
            const row: TaxonomyTerm = { ...content, aliases, scope_history: scopeHistory, id: before?.id ?? this.id(), revision: (before?.revision ?? 0) + 1, created_at: before?.created_at ?? now, updated_at: now };
            await store.put(row);
            await store.audit(actor.id, before ? 'update' : 'create', before, row);
            await store.saveOperation(actor.id, key, { fingerprint, result: row });
            return row;
        });
    }
    async change(actor: TaxonomyActor, method: string, id: string | undefined, input: unknown, key: unknown) {
        if (!(method === 'POST' && !id || method === 'PATCH' && !!id)) methodNotAllowed(id ? ['PATCH'] : ['POST'], '仅支持新增和修改词条；停用请修改 enabled。');
        return this.save(actor, input, key, id);
    }
}
