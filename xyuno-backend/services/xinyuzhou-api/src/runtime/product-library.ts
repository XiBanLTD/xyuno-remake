import type { TaxonomyTerm } from '../business/ports/taxonomy.js';
import type { PoolClient } from 'pg';
import type { Database } from '../data/database.js';
import { PgLibraryRepository } from '../data/repositories/product-library.js';
import { PgFeaturedRepository } from '../data/repositories/product-featured.js';
import { LibraryService } from '../business/product/library.js';
import type { LibraryDependencies, LibraryScope, LibraryContext, LibraryAccount } from '../business/ports/product-library.js';
import { libraryQuery } from '../api/product/library-query.js';
import { legacyAsync } from '../api/failures.js';
import { ruleAsync } from '../api/conversations/legacy-errors.js';
type Connection = Database | PoolClient;
interface LegacyLibraryHost {
    taxonomySnapshot?: () => Promise<TaxonomyTerm[]>;
    enforce(account: LibraryAccount, options: Parameters<LibraryDependencies['product']['enforce']>[1] & {
        client: Connection;
    }): ReturnType<LibraryDependencies['product']['enforce']>;
    publication(client: Connection, ...args: Parameters<LibraryDependencies['product']['publication']>): ReturnType<LibraryDependencies['product']['publication']>;
    event(client: Connection, ...args: Parameters<LibraryDependencies['product']['event']>): ReturnType<LibraryDependencies['product']['event']>;
    account(client: Connection, ...args: Parameters<LibraryDependencies['product']['account']>): ReturnType<LibraryDependencies['product']['account']>;
    blocked(client: Connection, ...args: Parameters<LibraryDependencies['product']['blocked']>): ReturnType<LibraryDependencies['product']['blocked']>;
    works: {
        publicGet(client: Connection, ...args: Parameters<LibraryDependencies['works']['publicGet']>): ReturnType<LibraryDependencies['works']['publicGet']>;
    };
    like(client: Connection, context: LegacyLibraryContext, type: string, id: string): Promise<unknown>;
    comments(client: Connection, context: LegacyLibraryContext, type: string, id: string): Promise<unknown>;
}
interface LegacyLibraryContext {
    account: LibraryAccount;
    params: string[];
    query?: URLSearchParams;
    method?: string;
    body?: unknown;
    safety?: LibraryContext['safety'];
    publication?: unknown;
    [key: string]: unknown;
}
function context(value: LegacyLibraryContext): LibraryContext { return { ...value, query: value.query ? libraryQuery(value.query) : undefined }; }
function scope(host: LegacyLibraryHost, client: Connection, original?: LegacyLibraryContext): LibraryScope {
    return {
        taxonomySnapshot: host.taxonomySnapshot,
        library: new PgLibraryRepository(client), featured: new PgFeaturedRepository(client),
        product: { enforce: (account, options) => ruleAsync(() => host.enforce(account, { ...options, client })), publication: (...args) => ruleAsync(() => host.publication(client, ...args)), event: (...args) => ruleAsync(() => host.event(client, ...args)), account: (...args) => ruleAsync(() => host.account(client, ...args)), blocked: (...args) => ruleAsync(() => host.blocked(client, ...args)) },
        works: { publicGet: (...args) => ruleAsync(() => host.works.publicGet(client, ...args)) },
        social: { like: (_context, type, id) => ruleAsync(() => host.like(client, original!, type, id)), comments: (_context, type, id) => ruleAsync(() => host.comments(client, original!, type, id)) },
    };
}
const service = new LibraryService();
// Context fields are supplied by the route dispatcher; only the query transport
// object is converted here. Each use case still performs its original validation.
type Method = Exclude<keyof LibraryService, 'migrateLegacyLibrary'>;
function invoke(host: LegacyLibraryHost, method: Method, client: Connection, input: LegacyLibraryContext) {
    const value = context(input), bound = scope(host, client, input);
    return legacyAsync(() => {
        switch (method) {
            case 'catalogTags': return service.catalogTags(bound, value as Parameters<LibraryService['catalogTags']>[1]);
            case 'catalogStatus': return service.catalogStatus(bound, value as Parameters<LibraryService['catalogStatus']>[1]);
            case 'workView': return service.workView(bound, value);
            case 'albums': return service.albums(bound, value as Parameters<LibraryService['albums']>[1]);
            case 'albumUpdate': return service.albumUpdate(bound, value as Parameters<LibraryService['albumUpdate']>[1]);
            case 'collections': return service.collections(bound, value as Parameters<LibraryService['collections']>[1]);
            case 'collectionUpdate': return service.collectionUpdate(bound, value as Parameters<LibraryService['collectionUpdate']>[1]);
            case 'history': return service.history(bound, value as Parameters<LibraryService['history']>[1]);
            case 'catalogWorks': return service.catalogWorks(bound, value as Parameters<LibraryService['catalogWorks']>[1]);
            case 'likedWorks': return service.likedWorks(bound, value as Parameters<LibraryService['likedWorks']>[1]);
            case 'workInteraction': return service.workInteraction(bound, value);
            case 'workLike': return service.workLike(bound, value);
            case 'workComments': return service.workComments(bound, value);
            case 'author': return service.author(bound, value as Parameters<LibraryService['author']>[1]);
        }
    });
}
export const libraryMethods = {
    catalogTags(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'catalogTags', c, v); },
    catalogStatus(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'catalogStatus', c, v); },
    workView(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'workView', c, v); },
    migrateLegacyLibrary(this: LegacyLibraryHost, c: Connection, account: LibraryAccount) { return legacyAsync(() => service.migrateLegacyLibrary(scope(this, c), account)); },
    albums(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'albums', c, v); },
    albumUpdate(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'albumUpdate', c, v); },
    collections(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'collections', c, v); },
    collectionUpdate(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'collectionUpdate', c, v); },
    history(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'history', c, v); },
    catalogWorks(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'catalogWorks', c, v); },
    likedWorks(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'likedWorks', c, v); },
    workInteraction(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'workInteraction', c, v); },
    workLike(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'workLike', c, v); },
    workComments(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'workComments', c, v); },
    author(this: LegacyLibraryHost, c: Connection, v: LegacyLibraryContext) { return invoke(this, 'author', c, v); },
};
