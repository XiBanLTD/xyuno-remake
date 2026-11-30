import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectTaxonomyContent, resolveTaxonomyWrite, taxonomyContentChanged, taxonomyValues } from '../../src/business/taxonomy/resolver.js';
import { WorksService, validateContent } from '../../src/business/works/service.js';
const base = { aliases: [], scope: 'character', enabled: true, create_visible: true, discover_visible: true, create_order: 0, discover_order: 0, revision: 1, created_at: '', updated_at: '' };
const terms = [
    { ...base, id: 'world-modern', kind: 'category', name: '现代', aliases: ['近代现代'] },
    { ...base, id: 'world-old', kind: 'category', name: '旧时代', enabled: false },
    { ...base, id: 'tag-slow', kind: 'tag', name: '慢慢来', aliases: ['慢热'], scope: 'all' },
];
test('write accepts ids, stores canonical strings and stable refs, projects old names', () => {
    const content = resolveTaxonomyWrite(terms, 'character', { category_ids: ['world-modern'], tags: ['慢热', '自定义'] });
    assert.deepEqual(content, { categories: ['现代'], category_ids: ['world-modern'], tags: ['慢慢来', '自定义'], tag_ids: ['tag-slow'] });
    assert.deepEqual(projectTaxonomyContent(terms, 'character', { categories: ['近代现代'], tags: ['慢热', '自定义'] }), content);
    assert.deepEqual(taxonomyValues(terms[0]), ['world-modern', '现代', '近代现代']);
    assert.throws(() => resolveTaxonomyWrite(terms, 'character', { categories: ['随便分类'] }), { code: 'invalid_category' });
    assert.throws(() => resolveTaxonomyWrite(terms, 'character', { categories: ['现代'], category_ids: ['world-old'] }), { code: 'taxonomy_reference_conflict' });
});
test('old multi-category and disabled choices may be retained or removed, no new disabled selection', () => {
    const old = { categories: ['近代现代', '旧时代', '遗留分类'] };
    assert.deepEqual(resolveTaxonomyWrite(terms, 'character', old, old).categories, ['现代', '旧时代', '遗留分类']);
    assert.deepEqual(resolveTaxonomyWrite(terms, 'character', { categories: ['旧时代'] }, old).categories, ['旧时代']);
    assert.throws(() => resolveTaxonomyWrite(terms, 'character', { categories: ['旧时代'] }), { code: 'invalid_category' });
    assert.throws(() => resolveTaxonomyWrite(terms, 'character', { categories: ['现代', '现代'] }), { code: 'duplicate_taxonomy' });
});
test('title-only save preserves legacy categories and refs without requiring unavailable taxonomy', async () => {
    const work = { id: 'work', account_id: 'owner', kind: 'character', name: '之前', revision: 4, content: { categories: ['近代现代', '旧时代'], category_ids: ['world-modern', 'world-old'], tags: ['慢热'] } };
    let reads = 0;
    const scope = { works: { findPersonal: async () => work, updatePersonal: async args => ({ rows: [{ ...work, name: args[2], content: JSON.parse(args[3]) }] }) }, assets: { references: async () => {} } };
    const service = new WorksService(scope, async () => { reads++; throw Error('unavailable'); });
    const row = await service.update(scope, { id: 'owner' }, 'work', { name: '之后', revision: 4, content: { categories: work.content.categories, tags: work.content.tags } });
    assert.equal(row.name, '之后');
    assert.deepEqual(row.content.category_ids, work.content.category_ids);
    assert.equal(reads, 0);
    assert.equal(taxonomyContentChanged({ categories: ['a'] }, { categories: ['a'], category_ids: ['id'] }), false);
});
test('normal content validation accepts server refs while rejecting invalid refs', () => {
    assert.deepEqual(validateContent('character', { category_ids: ['world-modern'], tag_ids: ['tag-slow'] }).category_ids, ['world-modern']);
    assert.throws(() => validateContent('character', { category_ids: [3] }), { code: 'invalid_taxonomy_reference' });
});
test('disabled or hidden recommendations remain valid custom text but cannot be newly selected by id', () => {
    const hidden = [{ ...terms[2], enabled: false }];
    const custom = resolveTaxonomyWrite(hidden, 'character', { tags: ['慢热'], tag_ids: [] });
    assert.deepEqual(custom, { tags: ['慢热'], tag_ids: [] });
    assert.deepEqual(projectTaxonomyContent(hidden, 'character', custom), custom);
    assert.deepEqual(resolveTaxonomyWrite(hidden, 'character', { tags: ['慢热'] }), custom);
    assert.throws(() => resolveTaxonomyWrite(hidden, 'character', { tag_ids: ['tag-slow'] }), { code: 'disabled_tag' });
    const retained = resolveTaxonomyWrite(hidden, 'character', { tags: ['慢热'], tag_ids: ['tag-slow'] }, { tags: ['慢热'], tag_ids: ['tag-slow'] });
    assert.deepEqual(retained, { tags: ['慢慢来'], tag_ids: ['tag-slow'] });
});
test('narrowed scope preserves old identities and aliases without permitting new official selection', () => {
    const narrowed = [{ ...terms[2], scope: 'story', scope_history: ['all', 'story'] }];
    const old = { tags: ['慢热'], tag_ids: ['tag-slow'] };
    assert.deepEqual(projectTaxonomyContent(narrowed, 'character', old), { tags: ['慢慢来'], tag_ids: ['tag-slow'] });
    assert.deepEqual(resolveTaxonomyWrite(narrowed, 'character', old, old), { tags: ['慢慢来'], tag_ids: ['tag-slow'] });
    assert.throws(() => resolveTaxonomyWrite(narrowed, 'character', { tag_ids: ['tag-slow'] }), { code: 'disabled_tag' });
});
test('unclassified personal listing does not require taxonomy communication', async () => {
    const scope = { works: { listPersonal: async () => ({ rows: [{ id: 'empty', kind: 'character', content: {} }] }) } };
    const service = new WorksService(scope, async () => { throw Error('unavailable'); });
    assert.equal((await service.list({ id: 'owner' }, { limit: 10, cursor: '' }, null)).items[0].id, 'empty');
});
test('normal work create and update enforce category selection while disabled labels remain custom text', async () => {
    const disabled = [{ ...terms[2], enabled: false }];
    let current;
    const scope = {
        works: {
            createPersonal: async args => ({ rows: [current = { id: args[0], account_id: args[1], kind: args[2], name: args[3], content: JSON.parse(args[4]), revision: 1 }] }),
            findPersonal: async () => current,
            updatePersonal: async args => ({ rows: [current = { ...current, name: args[2], content: JSON.parse(args[3]), revision: current.revision + 1 }] }),
        }, assets: { references: async () => {} },
    };
    const service = new WorksService(scope, async () => [...terms.filter(term => term.kind === 'category'), ...disabled]);
    await assert.rejects(service.create(scope, { id: 'owner' }, { kind: 'character', name: '角色', content: { category_ids: ['world-old'] } }), { code: 'invalid_category' });
    await assert.rejects(service.create(scope, { id: 'owner' }, { kind: 'character', name: '角色', content: { tag_ids: ['tag-slow'] } }), { code: 'disabled_tag' });
    const created = await service.create(scope, { id: 'owner' }, { kind: 'character', name: '角色', content: { category_ids: ['world-modern'], tags: ['慢热', '自己的标签'], tag_ids: [] } });
    assert.deepEqual(created.content.categories, ['现代']);
    assert.deepEqual(created.content.tags, ['慢热', '自己的标签']);
    assert.deepEqual(created.content.tag_ids, []);
    const updated = await service.update(scope, { id: 'owner' }, created.id, { revision: 1, content: { ...created.content, tags: ['慢热', '另一标签'] } });
    assert.deepEqual(updated.content.tags, ['慢热', '另一标签']);
    const title = await service.update(scope, { id: 'owner' }, created.id, { revision: 2, name: '改标题' });
    assert.deepEqual(title.content.tags, ['慢热', '另一标签']);
    assert.deepEqual(title.content.category_ids, ['world-modern']);
});
