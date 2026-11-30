import type { TaxonomyKind, TaxonomyTerm } from '../ports/taxonomy.js';
import type { WorkContent } from '../ports/works.js';
import { requireValue } from '../rules.js';

export type TaxonomySnapshotReader = () => Promise<TaxonomyTerm[]>;
type Content = Pick<WorkContent, 'categories' | 'tags' | 'category_ids' | 'tag_ids'>;
const comparable = (value: string) => value.trim().toLocaleLowerCase();
export function taxonomyTerm(terms: readonly TaxonomyTerm[], kind: TaxonomyKind, scope: string, value: string) {
    const byKind = terms.filter(term => term.kind === kind);
    const applicable = byKind.filter(term => [term.scope, ...(term.scope_history ?? [])].some(used => used === 'all' || used === scope));
    return byKind.find(term => term.id === value) ?? applicable.find(term => [term.name, ...term.aliases].some(name => comparable(name) === comparable(value)));
}
export function taxonomyValues(term: TaxonomyTerm): string[] { return [...new Set([term.id, term.name, ...term.aliases])]; }
function values(content: Content, kind: TaxonomyKind) { return kind === 'category' ? content.categories ?? [] : content.tags ?? []; }
function references(content: Content, kind: TaxonomyKind) { return kind === 'category' ? content.category_ids : content.tag_ids; }
function selected(terms: readonly TaxonomyTerm[], kind: TaxonomyKind, scope: string, content: Content) {
    const refs = references(content, kind);
    if (kind === 'tag' && refs !== undefined) return new Set(refs);
    return new Set([...values(content, kind), ...(refs ?? [])].map(value => taxonomyTerm(terms, kind, scope, value)?.id ?? value));
}
export function taxonomyContentChanged(content: Content, previous: Content = {}) {
    return (['categories', 'tags'] as const).some(field => JSON.stringify(content[field] ?? []) !== JSON.stringify(previous[field] ?? [])) || (['category_ids', 'tag_ids'] as const).some(field => content[field] !== undefined && JSON.stringify(content[field]) !== JSON.stringify(previous[field] ?? []));
}
/** Keep readable strings for existing prompt/render consumers and persist stable references. */
export function resolveTaxonomyWrite(terms: readonly TaxonomyTerm[], scope: string, content: WorkContent, previous: WorkContent = {}): WorkContent {
    const result = { ...content };
    for (const kind of ['category', 'tag'] as const) {
        const field = kind === 'category' ? 'categories' : 'tags', idField = kind === 'category' ? 'category_ids' : 'tag_ids';
        if (content[field] === undefined && content[idField] === undefined) continue;
        const previousSelected = selected(terms, kind, scope, previous);
        const suppliedIds = content[idField];
        const inputValues = values(content, kind);
        if (suppliedIds) {
            const byId = suppliedIds.map(value => taxonomyTerm(terms, kind, scope, value));
            requireValue(byId.every((term, i) => term && term.id === suppliedIds[i]), 'invalid_taxonomy_reference', '作品词条引用无效。');
            if (content[field] !== undefined) {
                const fromNames = inputValues.map(value => taxonomyTerm(terms, kind, scope, value)).filter(term => term !== undefined);
                requireValue((kind === 'tag' || fromNames.every(term => suppliedIds.includes(term.id))) && byId.every(term => inputValues.some(value => taxonomyTerm(terms, kind, scope, value)?.id === term!.id)), 'taxonomy_reference_conflict', '作品词条名称与引用不一致。');
            }
        }
        const submitted = content[field] === undefined ? suppliedIds ?? [] : inputValues;
        const names: string[] = [], ids: string[] = [], identities: string[] = [];
        for (const value of submitted) {
            const matched = taxonomyTerm(terms, kind, scope, value);
            const retained = matched ? previousSelected.has(matched.id) : previousSelected.has(value);
            const explicit = matched && (value === matched.id || suppliedIds?.includes(matched.id));
            const applicable = matched && (matched.scope === 'all' || matched.scope === scope);
            const term = kind === 'category' || explicit || suppliedIds === undefined && matched && (retained || applicable && matched.enabled && matched.create_visible) ? matched : undefined;
            const identity = term?.id ?? value;
            if (kind === 'category') requireValue(term ? retained || applicable && term.enabled && term.create_visible : retained, 'invalid_category', '请选择当前启用的世界观分类。');
            if (kind === 'tag' && term) requireValue(retained || applicable && term.enabled && term.create_visible, 'disabled_tag', '该推荐标签当前不可新增选择，可作为自定义文本使用。');
            identities.push(identity);
            names.push(term?.name ?? value);
            if (term) ids.push(term.id);
        }
        requireValue(new Set(identities).size === identities.length, 'duplicate_taxonomy', '作品分类或标签不能重复。');
        if (kind === 'category') requireValue(identities.length <= 1 || identities.every(value => previousSelected.has(value)), 'category_single_selection', '新增世界观分类只允许单选；历史多分类可保留或移除。');
        result[field] = names;
        result[idField] = ids;
    }
    return result;
}
/** Read projection never writes history or changes revision. Unknown custom values survive. */
export function projectTaxonomyContent(terms: readonly TaxonomyTerm[], scope: string, content: WorkContent): WorkContent {
    const result = { ...content };
    for (const kind of ['category', 'tag'] as const) {
        const field = kind === 'category' ? 'categories' : 'tags', idField = kind === 'category' ? 'category_ids' : 'tag_ids';
        if (content[field] === undefined && content[idField] === undefined) continue;
        const names = values(content, kind).map(value => {
            const term = taxonomyTerm(terms, kind, scope, value);
            return term && (kind === 'category' || content.tag_ids === undefined || content.tag_ids.includes(term.id)) ? term.name : value;
        });
        const refs = (references(content, kind) ?? []).map(value => taxonomyTerm(terms, kind, scope, value)).filter(term => term !== undefined);
        result[field] = [...new Set([...names, ...refs.map(term => term.name)])];
        result[idField] = [...selected(terms, kind, scope, content)].filter(value => terms.some(term => term.id === value));
    }
    if (content.cast) result.cast = content.cast.map(role => ({ ...role, content: projectTaxonomyContent(terms, 'character', role.content) }));
    return result;
}

export function hasTaxonomyContent(content: WorkContent): boolean {
    return !!(content.categories?.length || content.tags?.length || content.category_ids?.length || content.tag_ids?.length || content.cast?.some(role => hasTaxonomyContent(role.content)));
}
