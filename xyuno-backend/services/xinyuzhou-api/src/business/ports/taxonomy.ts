export type TaxonomyKind = 'category' | 'tag';
export type TaxonomyScope = 'character' | 'story' | 'all';
export type TaxonomySurface = 'create' | 'discover';
export interface TaxonomyTerm {
    id: string;
    kind: TaxonomyKind;
    name: string;
    aliases: string[];
    scope: TaxonomyScope;
    scope_history?: TaxonomyScope[];
    create_visible: boolean;
    discover_visible: boolean;
    create_order: number;
    discover_order: number;
    enabled: boolean;
    revision: number;
    created_at: string;
    updated_at: string;
}
export interface TaxonomyQuery {
    kind?: TaxonomyKind;
    scope?: TaxonomyScope;
    surface?: TaxonomySurface;
    include_disabled?: boolean;
}
export interface TaxonomyOperation { fingerprint: string; result: TaxonomyTerm }
export interface TaxonomyStore {
    list(): Promise<TaxonomyTerm[]>;
    get(id: string): Promise<TaxonomyTerm | undefined>;
    put(term: TaxonomyTerm): Promise<void>;
    operation(actor: string, key: string): Promise<TaxonomyOperation | undefined>;
    saveOperation(actor: string, key: string, operation: TaxonomyOperation): Promise<void>;
    audit(actor: string, action: string, before: TaxonomyTerm | undefined, after: TaxonomyTerm): Promise<void>;
}
export interface TaxonomyRepository {
    transaction<T>(write: boolean, run: (store: TaxonomyStore) => Promise<T>): Promise<T>;
}
