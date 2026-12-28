import type { TaxonomyTerm } from './taxonomy.js';
import type { ProductAccount, ProductSafety, ProductPublication, EnforceOptions } from './product-core.js';
import type { FeaturedRepository } from './product-featured.js';
export interface LibraryAccount extends ProductAccount {
    display?: {
        name?: string;
    };
}
export interface LibraryQuery {
    limit: string | null;
    cursor: string | null;
    kind: string | null;
    ids: string[];
    stats: string | null;
    album_id: string | null;
    q: string | null;
    category: string | null;
    tag: string | null;
    author_id: string | null;
    sort: string | null;
    view: string | null;
    orientation: string | null;
    preference: string | null;
    gameplay: string | null;
    world: string | null;
    tags: string[];
    publications: string | null;
}
export interface LibraryContext {
    account: LibraryAccount;
    method?: string;
    body?: unknown;
    params: string[];
    query?: LibraryQuery;
    safety?: ProductSafety;
    publication?: unknown;
    [key: string]: unknown;
}
export interface LibraryCard extends Record<string, unknown> {
    id: string;
    name?: string;
    content?: unknown;
    available?: boolean;
    interaction_publication_id?: string | null;
}
export interface LibraryAlbum extends Record<string, unknown> {
    id: string;
    account_id: string;
    name: string;
    description: string;
    created_at: Date;
    updated_at: Date;
    item_count?: number;
}
export interface LibraryCollection extends Record<string, unknown> {
    id: string;
    account_id: string;
    publication_id: string | null;
    work_id: string | null;
    album_id: string | null;
    created_at: Date;
}
export interface LibraryCollectionCard extends LibraryCollection {
    available: boolean;
    name: string;
    cover: string | null;
    content: unknown;
    author_name: string;
    interaction_publication_id: string | null;
    heat: number;
    like_count: number;
    own_like_count: number;
    liked: boolean;
}
export interface LegacyLibraryPreferences extends Record<string, unknown> {
    preferences?: {
        library?: {
            albums?: unknown;
            collections?: unknown;
        };
    };
}
export interface LibraryInteraction extends Record<string, unknown> {
    liked: boolean;
    collected: boolean;
    own_like_count: number;
    likes: number;
    collections: number;
    comments: number;
    read_count: number;
    heat_seed: number;
}
export interface LibraryCounts extends Record<string, unknown> {
    followers: number;
    following: number;
    works: number;
    creator: boolean;
    followed: boolean;
}
export interface LibraryHistory extends Record<string, unknown> {
    account_id: string;
    publication_id: string;
    seen_at: Date;
}
export interface LibraryStats extends Record<string, unknown> {
    read_count: number;
    heat_seed: number;
    like_count: number;
}
export interface LibraryDependencies {
    taxonomySnapshot?: () => Promise<TaxonomyTerm[]>;
    product: {
        enforce(account: LibraryAccount, options?: EnforceOptions): Promise<ProductSafety>;
        publication(account: LibraryAccount, id: unknown, options?: {
            safety?: ProductSafety;
            metadataOnly?: boolean;
        }): Promise<ProductPublication>;
        event(accountId: string, kind: string, id: string, payload: unknown): Promise<unknown>;
        account(id: string): Promise<{
            id: string;
            display: {
                name?: string;
                avatar?: string;
                bio?: string;
            };
        }>;
        blocked(accountId: string, otherId: string): Promise<boolean>;
    };
    works: {
        publicGet(account: LibraryAccount, id: string, lock: boolean, safety?: ProductSafety): Promise<LibraryCard>;
    };
    social: {
        like(context: LibraryContext, type: string, id: string): Promise<unknown>;
        comments(context: LibraryContext, type: string, id: string): Promise<unknown>;
    };
}
export interface LibraryScope extends LibraryDependencies {
    library: LibraryRepository;
    featured: FeaturedRepository;
}
export interface TaxonomyCatalogFilter { type: 'category' | 'tag' | 'world'; input: string; terms: {id:string;scopes:string[];values:string[]}[] }
export interface LibraryRepository {
    catalogTags(values: [
        accountId: string,
        kind: string,
        youth: boolean
    ], terms?: TaxonomyTerm[]): Promise<{
        rows: {
            tag: string;
            count: number;
        }[];
    }>;
    catalogStatus(values: [
        accountId: string,
        ids: string[],
        youth: boolean
    ], stats: boolean): Promise<{
        rows: LibraryCard[];
    }>;
    lockAccount(values: [
        key: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    migrationExists(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    lockPreferences(values: [
        accountId: string
    ]): Promise<{
        rows: LegacyLibraryPreferences[];
    }>;
    migrateAlbum(values: [
        id: string,
        accountId: string,
        name: string,
        description: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    findLegacyPersonal(values: [
        accountId: string,
        reference: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    findLegacyPublication(values: [
        id: string,
        accountId: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    migrateCollection(values: [
        id: string,
        accountId: string,
        publicationId: string | null,
        workId: string | null,
        albumId: string | null
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    recordMigration(values: [
        accountId: string,
        report: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    albums(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]): Promise<{
        rows: LibraryAlbum[];
    }>;
    createAlbum(values: [
        id: string,
        accountId: string,
        name: string,
        description: string
    ]): Promise<{
        rows: LibraryAlbum[];
    }>;
    lockAlbum(values: [
        id: string,
        accountId: string
    ]): Promise<{
        rows: LibraryAlbum[];
    }>;
    deleteAlbum(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    updateAlbum(values: [
        id: string,
        name: string,
        description: string
    ]): Promise<{
        rows: LibraryAlbum[];
    }>;
    collections(values: [
        accountId: string,
        cursor: string,
        album: string,
        limit: number,
        youth: boolean
    ]): Promise<{
        rows: LibraryCollectionCard[];
    }>;
    ownedWork(values: [
        id: unknown,
        accountId: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    ownedAlbum(values: [
        id: unknown,
        accountId: string
    ]): Promise<{
        rows: {
            id: string;
        }[];
    }>;
    lockExistingCollection(values: [
        accountId: string,
        publicationId: unknown,
        workId: unknown
    ]): Promise<{
        rows: LibraryCollection[];
    }>;
    moveCollection(values: [
        id: string,
        albumId: unknown
    ]): Promise<{
        rows: LibraryCollection[];
    }>;
    createCollection(values: [
        id: string,
        accountId: string,
        publicationId: unknown,
        workId: unknown,
        albumId: unknown
    ]): Promise<{
        rows: LibraryCollection[];
    }>;
    existingCollection(values: [
        accountId: string,
        publicationId: unknown,
        workId: unknown
    ]): Promise<{
        rows: LibraryCollection[];
    }>;
    lockCollection(values: [
        id: string,
        accountId: string
    ]): Promise<{
        rows: LibraryCollection[];
    }>;
    deleteCollection(values: [
        id: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    countRead(values: [
        accountId: string,
        publicationId: unknown
    ]): Promise<{
        rows: {
            publication_id: string;
        }[];
    }>;
    incrementReads(values: [
        id: unknown
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    expireHistory(values: [
        accountId: string
    ]): Promise<{
        rows: Record<string, unknown>[];
    }>;
    recordHistory(values: [
        accountId: string,
        publicationId: unknown
    ]): Promise<{
        rows: LibraryHistory[];
    }>;
    historyStats(values: [
        id: unknown
    ]): Promise<{
        rows: LibraryStats[];
    }>;
    history(values: [
        accountId: string,
        limit: number,
        offset: number,
        youth: boolean
    ]): Promise<{
        rows: LibraryCard[];
    }>;
    catalogWorks(values: [
        accountId: string,
        q: string,
        kind: string,
        category: string,
        tag: string,
        author: string,
        youth: boolean,
        limit: number,
        after: string | null,
        selected: string[],
        tags: string[]
    ], sort: string, view: string, taxonomy?: TaxonomyCatalogFilter[]): Promise<{
        rows: LibraryCard[];
    }>;
    likedWorks(values: [
        accountId: string,
        cursor: string,
        youth: boolean,
        limit: number
    ]): Promise<{
        rows: LibraryCard[];
    }>;
    interaction(values: [
        accountId: string,
        id: string
    ]): Promise<{
        rows: LibraryInteraction[];
    }>;
    authorCounts(values: [
        authorId: string,
        accountId: string
    ]): Promise<{
        rows: LibraryCounts[];
    }>;
}
