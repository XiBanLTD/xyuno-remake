// Characterization of the prompts management list (`PromptsService.read` with an empty route): which schemes each role sees, how platform and tenant
// schemes combine, ownership/status/q/tags filters, ordering, paging, `total`, `tag_options` and every response field.
// Expected results live in fixtures/prompts-list.golden.json and were captured from the implementation that filtered in Node
// (`store.all()` + JS filter/sort/slice); they must stay byte-identical when filtering moves into SQL.
// Regenerate only after a deliberate behaviour change: UPDATE_PROMPTS_LIST_GOLDEN=1 node --import tsx --test tests/prompts-list.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Database } from '../src/data/database.js';
import { temporaryPostgres } from './helpers/postgres.mjs';
import { PgPromptRepository } from '../src/data/prompts.js';
import { PromptsService } from '../src/business/prompts/service.js';
import { BusinessError } from '../src/business/rules.js';
import type { PromptContent } from '@xinyuzhou/contracts/prompt-config';

// Q13/D3 用户 2026-12-28 授权：page、page_size 越界的错误由 invalid「整数参数超出范围。」改为 invalid_pagination「分页参数无效。」，筛选项错误（选项、标签）由 invalid 改为 invalid_field，golden 中只有这些错误项变化。
const goldenUrl = new URL('./fixtures/prompts-list.golden.json', import.meta.url);
const content: PromptContent = { sections: [{ id: 'role', title: '角色', body: '你好 {{name}}', enabled: true, includeTitle: true, headingLevel: 2 }], variables: [{ id: 'name', name: 'name', label: '名称', group: '', description: '', type: 'text', source: 'admin', required: true }], configText: '{}' };
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const at = (day: number, second = 0) => new Date(Date.UTC(2026, 0, day, 10, 0, second)).toISOString();

type Actor = { id: string; name: string; role: string; tenant_id: string | null; permissions?: unknown; capabilities?: unknown };
const root: Actor = { id: 'root', name: 'root', role: 'superadmin', tenant_id: null };
const dealer = (id: string, tenant_id: string): Actor => ({ id, name: id, role: 'dealer', tenant_id });
const dealerA = dealer('dealer-a', 'tenant-a'), dealerB = dealer('dealer-b', 'tenant-b');
const adminA: Actor = { id: 'admin-a', name: 'admin-a', role: 'admin', tenant_id: 'tenant-a', permissions: ['product.prompt.manage'] };
const adminA2: Actor = { id: 'admin-a2', name: 'admin-a2', role: 'admin', tenant_id: 'tenant-a', capabilities: ['product.prompt.manage'] };
// Tenant ids that a careless prefix, case-insensitive or LIKE match would confuse with tenant-a.
const lookalikes = [dealer('dealer-ab', 'tenant-ab'), dealer('dealer-upper', 'TENANT-A'), dealer('dealer-percent', 'tenant-%'), dealer('dealer-underscore', 'tenant_a')];
const forbidden: Actor[] = [{ id: 'admin-none', name: 'n', role: 'admin', tenant_id: 'tenant-a' }, { id: 'admin-no-tenant', name: 'n', role: 'admin', tenant_id: null, permissions: ['product.prompt.manage'] }, { id: 'dealer-no-tenant', name: 'n', role: 'dealer', tenant_id: null }, { id: 'viewer', name: 'n', role: 'viewer', tenant_id: 'tenant-a' }];

type Over = { name: string; purpose?: string; tags?: string[]; tag_colors?: Record<string, string>; visibility?: 'public' | 'private' };
const ids = {
    alpha: uuid(1), hidden: uuid(2), switched: uuid(3), beta: uuid(4), archived: uuid(5), tieHigh: uuid(7), tieLow: uuid(6), ecole: uuid(8), kelvin: uuid(9), istanbul: uuid(10), wildcard: uuid(11), cross: uuid(12), legacy: uuid(13), empty: uuid(14),
    a1: uuid(21), a2: uuid(22), a3: uuid(23), aCopy: uuid(24), aArchived: uuid(25), aAdmin: uuid(26), aPublished: uuid(27),
    b1: uuid(41), b2: uuid(42), ab: uuid(51), upper: uuid(52), percent: uuid(53), underscore: uuid(54),
};

let clock = at(1), nextId = uuid(0);
async function seed(service: PromptsService, repository: PgPromptRepository) {
    let operations = 0;
    const body = (over: Over) => ({ name: over.name, purpose: over.purpose ?? '用途', tags: over.tags ?? [], ...(over.tag_colors ? { tag_colors: over.tag_colors } : {}), visibility: over.visibility ?? 'public', content: structuredClone(content) });
    const revision = async (actor: Actor, id: string) => (await service.read(actor, [id], new Map()) as { revision: number }).revision;
    const create = async (actor: Actor, n: number, day: number, second: number, over: Over) => { clock = at(day, second); nextId = uuid(n); await service.write(actor, [], body(over)); return uuid(n); };
    const save = async (actor: Actor, id: string, day: number, second: number, over: Over) => { const current = await revision(actor, id); clock = at(day, second); await service.write(actor, [id, 'save'], { ...body(over), revision: current }); };
    const publish = async (actor: Actor, id: string, day: number, second: number) => { const current = await revision(actor, id); clock = at(day, second); await service.write(actor, [id, 'publish'], { revision: current, operation_id: `publish-${++operations}-${id.slice(-4)}`, note: '' }); };
    const archive = async (actor: Actor, id: string, day: number, second: number) => { const current = await revision(actor, id); clock = at(day, second); await service.write(actor, [id, 'archive'], { revision: current }); };

    // Platform schemes (owner_id null). A draft that differs from what was published, a published-then-private scheme, an archived one.
    await create(root, 1, 2, 0, { name: 'Alpha 方案', purpose: '通用写作', tags: ['写作', '通用'], tag_colors: { 写作: '#ff0000' } });
    await publish(root, ids.alpha, 2, 30);
    await save(root, ids.alpha, 9, 0, { name: 'Alpha 草稿', purpose: '草稿用途', tags: ['写作', '草稿'] });
    await create(root, 2, 3, 0, { name: 'Hidden 私有', tags: ['内部'], visibility: 'private' });
    await create(root, 3, 3, 30, { name: 'Switch 方案', tags: ['通用', '切换'] });
    await publish(root, ids.switched, 4, 0);
    await save(root, ids.switched, 10, 0, { name: 'Switch 私有草稿', tags: ['切换'], visibility: 'private' });
    await publish(root, ids.switched, 11, 0);
    await create(root, 4, 5, 0, { name: 'Beta 方案', tags: ['通用'] });
    await publish(root, ids.beta, 5, 10);
    await save(root, ids.beta, 6, 0, { name: 'Beta 二版', tags: ['通用', '新'] });
    await publish(root, ids.beta, 6, 30);
    await create(root, 5, 7, 0, { name: 'Archived 方案', tags: ['归档'] });
    await publish(root, ids.archived, 7, 30);
    await archive(root, ids.archived, 12, 0);
    // Same name, same updated_at and published_at: only the id breaks the tie (the higher id is created first).
    await create(root, 7, 8, 0, { name: '同名方案', purpose: '同名一', tags: ['同名'] });
    await publish(root, ids.tieHigh, 8, 0);
    await create(root, 6, 8, 0, { name: '同名方案', purpose: '同名二', tags: ['同名'] });
    await publish(root, ids.tieLow, 8, 0);
    // Text that JS toLocaleLowerCase folds but a C-locale lower() or ILIKE would not, and LIKE metacharacters.
    await create(root, 8, 13, 0, { name: 'ÉCOLE Café', purpose: 'Ünïcode 说明', tags: ['Écrit', '写作'] });
    await publish(root, ids.ecole, 13, 30);
    await create(root, 9, 14, 0, { name: '\u212A方案', tags: ['\u212A标签'] });
    await publish(root, ids.kelvin, 14, 30);
    await create(root, 10, 15, 0, { name: 'İstanbul', tags: ['土耳其'] });
    await publish(root, ids.istanbul, 15, 30);
    await create(root, 11, 16, 0, { name: 'A%B_C\\D', purpose: '100%_\\', tags: ['通配'] });
    await publish(root, ids.wildcard, 16, 30);
    await create(root, 12, 17, 0, { name: 'cross', purpose: 'field', tags: [] });
    await publish(root, ids.cross, 17, 30);
    await repository.transaction(async store => {
        const version = { name: 'Legacy 方案', purpose: '旧快照', tags: ['旧'], visibility: 'public' as const, content: structuredClone(content), version: 1, published_at: at(18, 5), note: '', checksum: '0'.repeat(64), renderer_version: '1', revision: 2 };
        // A document without the owner_id key (not JSON null) belongs to nobody: it is neither readable nor editable for any role.
        await store.put({ id: uuid(60), owner_id: undefined as unknown as null, archived: false, revision: 1, updated_at: at(18, 30), name: 'Ownerless 方案', purpose: '无归属', tags: ['无归属'], visibility: 'public', content: structuredClone(content), versions: [{ ...version, name: 'Ownerless 方案', purpose: '无归属', tags: ['无归属'], published_at: at(18, 31) }] });
        await store.put({ id: ids.legacy, owner_id: null, archived: false, revision: 2, updated_at: at(18), name: 'Legacy 方案', purpose: '旧快照', tags: ['旧'], visibility: 'public', content: structuredClone(content), versions: [version] });
    });
    await create(root, 14, 19, 0, { name: 'Empty', purpose: '', tags: [] });
    await publish(root, ids.empty, 19, 30);
    for (let i = 0; i < 4; i++) { await create(root, 15 + i, 20 + i, 0, { name: `Filler ${i + 1}`, purpose: `填充 ${i + 1}`, tags: ['填充'] }); await publish(root, uuid(15 + i), 20 + i, 30); }

    // Tags that order differently under JS localeCompare (a < A < b < B, punctuation first) and under byte order (A < B < a < b).
    await create(root, 19, 25, 0, { name: 'Case 标签', tags: ['beta', 'Alpha', 'alpha', 'Beta', '_x', '-y'] });
    await publish(root, uuid(19), 25, 30);

    // Tenant schemes. Two share updated_at; one shares a name with platform schemes; one is a copy of a public platform scheme.
    await create(dealerA, 22, 30, 0, { name: 'tie A2', tags: ['写作'], visibility: 'private' });
    await create(dealerA, 21, 30, 0, { name: '租户 A1', purpose: '租户用途', tags: ['写作', '租户'], tag_colors: { 租户: '#00ff00' }, visibility: 'private' });
    await create(dealerA, 23, 31, 0, { name: '同名方案', purpose: '租户同名', tags: ['同名'], visibility: 'private' });
    clock = at(32); nextId = ids.aCopy; await service.write(dealerA, [ids.alpha, 'copy'], {});
    await create(dealerA, 25, 33, 0, { name: '租户归档', tags: ['归档'], visibility: 'private' });
    await archive(dealerA, ids.aArchived, 34, 0);
    await create(adminA, 26, 35, 0, { name: 'Admin A 方案', tags: ['写作'], visibility: 'private' });
    await create(dealerA, 27, 36, 0, { name: '租户已发布', tags: ['租户'], visibility: 'private' });
    await publish(dealerA, ids.aPublished, 36, 30);
    await create(dealerB, 41, 40, 0, { name: 'B 私有', tags: ['B'], visibility: 'private' });
    await create(dealerB, 42, 41, 0, { name: 'B 写作', tags: ['写作'], visibility: 'private' });
    await create(lookalikes[0]!, 51, 42, 0, { name: 'AB 方案', tags: ['写作'], visibility: 'private' });
    await create(lookalikes[1]!, 52, 43, 0, { name: 'Upper 方案', tags: ['写作'], visibility: 'private' });
    await create(lookalikes[2]!, 53, 44, 0, { name: 'Percent 方案', tags: ['写作'], visibility: 'private' });
    await create(lookalikes[3]!, 54, 45, 0, { name: 'Underscore 方案', tags: ['写作'], visibility: 'private' });
}

const qs = ['alpha', 'ALPHA', 'Alpha 草稿', '草稿', 'é', 'É', 'école', 'ÉCOLE', 'k', 'K', '\u212A', 'i', 'İ', 'i̇', 'ünï', 'Ünï', '%', '_', '\\', 'b_c', 'a%b', '100%', '"', "'", 'cross', 'cross\nfield', 'crossfield', '\n', ' ', '同名', '同名一', '租户', '写作', '用途', 'nomatch'];
const tagSets = [['写作'], ['写作', 'Écrit'], ['通用', '切换'], ['nonexistent'], [], ['\u212A标签'], ['K标签'], ['写作', '写作']];

function queries() {
    const out: Array<[Actor, Record<string, string>]> = [];
    const main = [root, dealerA, dealerB, adminA2];
    for (const actor of main) {
        out.push([actor, {}]);
        for (let page = 1; page <= 9; page++) out.push([actor, { page: String(page), page_size: '3' }]);
        out.push([actor, { page: '99', page_size: '3' }], [actor, { page: '1000000', page_size: '100' }], [actor, { page: '2', page_size: '1' }], [actor, { page_size: '100' }], [actor, { page: '2', page_size: '7' }]);
        for (const ownership of ['all', 'own', 'public']) for (const status of ['active', 'archived', 'all']) out.push([actor, { ownership, status, page_size: '100' }]);
        for (const q of qs) out.push([actor, { q, page_size: '100' }]);
        for (const tags of tagSets) out.push([actor, { tags: JSON.stringify(tags), page_size: '100' }]);
        out.push([actor, { q: 'a', tags: JSON.stringify(['写作']), ownership: 'own', status: 'all', page_size: '2', page: '2' }], [actor, { q: '方案', tags: JSON.stringify(['通用', '写作']), status: 'all', page_size: '4' }], [actor, { q: '同名', ownership: 'public', page_size: '1', page: '2' }], [actor, { q: 'É', tags: JSON.stringify(['Écrit']), page_size: '100' }], [actor, { status: 'archived', tags: JSON.stringify(['归档']), page_size: '100' }]);
        for (const [key, value] of [['page', '0'], ['page', 'abc'], ['page', '1000001'], ['page', '1.5'], ['page', ''], ['page_size', '0'], ['page_size', '101'], ['page_size', 'x'], ['ownership', 'x'], ['status', 'x'], ['tags', 'not json'], ['tags', '{}'], ['tags', '[""]'], ['tags', '[" "]'], ['tags', '[1]'], ['tags', JSON.stringify(Array.from({ length: 21 }, (_, i) => 't' + i))], ['tags', JSON.stringify(['x'.repeat(101)])]] as const) out.push([actor, { [key]: value }]);
    }
    for (const actor of [adminA, ...lookalikes]) out.push([actor, { page_size: '100' }], [actor, { ownership: 'own', status: 'all', page_size: '100' }], [actor, { q: '写作', page_size: '100' }]);
    for (const actor of forbidden) out.push([actor, {}], [actor, { page: '0' }]);
    return out;
}

test('prompts list keeps the visible set, filters, order, paging and fields', async t => {
    const temp = temporaryPostgres(), pool = new Database(temp.config, 'public');
    t.after(async () => { await pool.close(); temp.close(); });
    const repository = new PgPromptRepository(pool);
    await repository.initialize();
    const service = new PromptsService(repository, () => clock, () => nextId);
    await seed(service, repository);
    const entries: Array<Record<string, unknown>> = [];
    for (const [a, params] of queries()) {
        const key = `${a.id}|${JSON.stringify(params)}`;
        try {
            const result = await service.read(a, [], new Map(Object.entries(params))) as { items: Array<{ id: string }>; total: number; page: number; page_size: number; tag_options: string[] };
            const text = JSON.stringify(result);
            entries.push({ key, total: result.total, page: result.page, page_size: result.page_size, ids: result.items.map(item => item.id.slice(-2)), tag_options: result.tag_options, sha256: createHash('sha256').update(text).digest('hex'), ...(Object.keys(params).join() === 'page_size' && params.page_size === '100' && a.id !== 'admin-a2' ? { full: result } : {}) });
        } catch (error) {
            if (!(error instanceof BusinessError)) throw error;
            entries.push({ key, error: { kind: error.kind, code: error.code, message: error.message } });
        }
    }
    const actual = '[\n' + entries.map(entry => JSON.stringify(entry)).join(',\n') + '\n]\n';
    if (process.env.UPDATE_PROMPTS_LIST_GOLDEN === '1') writeFileSync(goldenUrl, actual);
    const expected = readFileSync(goldenUrl, 'utf8');
    const expectedEntries = JSON.parse(expected) as Array<Record<string, unknown>>;
    assert.equal(entries.length, expectedEntries.length);
    for (const [index, entry] of entries.entries()) assert.deepEqual(JSON.parse(JSON.stringify(entry)), expectedEntries[index], entry.key as string);
    assert.equal(actual, expected);

    // Readable anchors, independent of the golden file.
    const tenantIds = [ids.a1, ids.a2, ids.a3, ids.aCopy, ids.aArchived, ids.aAdmin, ids.aPublished, ids.b1, ids.b2, ids.ab, ids.upper, ids.percent, ids.underscore];
    const list = async (actor: Actor, params: Record<string, string> = {}) => await service.read(actor, [], new Map(Object.entries({ page_size: '100', ...params }))) as { items: Array<{ id: string; editable: boolean; name: string; updated_at: string }>; total: number };
    const rootAll = await list(root, { status: 'all' }), aAll = await list(dealerA, { status: 'all' });
    assert(rootAll.items.every(item => !tenantIds.includes(item.id)), 'a platform operator never lists tenant schemes');
    for (const actor of [root, dealerA]) assert((await list(actor, { q: '无归属', status: 'all' })).total === 0, 'a scheme without owner_id is invisible');
    assert(!aAll.items.some(item => [ids.hidden, ids.b1, ids.b2, ids.ab, ids.upper, ids.percent, ids.underscore].includes(item.id)));
    assert(aAll.items.some(item => item.id === ids.switched && item.name === 'Switch 方案'), 'a tenant sees the last public version of a platform scheme');
    assert.equal(aAll.items.find(item => item.id === ids.a1)!.editable, true);
    assert.equal(aAll.items.find(item => item.id === ids.alpha)!.editable, false);
    assert.deepEqual((await list(dealerA, { page_size: '100' })).items.map(item => item.id).filter(id => [ids.a1, ids.a2].includes(id)), [ids.a1, ids.a2], 'equal updated_at falls back to id');
});
