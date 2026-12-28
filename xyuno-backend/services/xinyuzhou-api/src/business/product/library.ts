import { taxonomyValues, projectTaxonomyContent } from '../taxonomy/resolver.js';
import type { WorkContent } from '../ports/works.js';
import { randomUUID, createHash } from 'node:crypto';
import { fields, text, requireValue, BusinessError } from '../rules.js';
import { page } from '../pagination.js';
import { withFeatured } from './featured.js';
import { enumValue } from './values.js';
import type { LibraryScope, LibraryContext, LibraryAccount, LibraryQuery, LibraryCard } from '../ports/product-library.js';
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
const json = (value: unknown) => JSON.stringify(value);
function required<T>(value: T | undefined): T { requireValue(value, 'not_found', '内容不存在或无权访问。', 'missing'); return value; }
/** Q13/D3 (PG15): the history cursor is an offset of 1 to 6 decimal digits, at most 100000; an empty or blank cursor is the first page. */
function historyOffset(cursor: string | null | undefined): number {
    if (!cursor?.trim()) return 0;
    requireValue(/^\d{1,6}$/.test(cursor) && Number(cursor) <= 100000, 'invalid_pagination', '分页参数无效。');
    return Number(cursor);
}
function pagination(query: LibraryQuery, maxCursor = 160) { const limit = Number(query.limit || 30); requireValue(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'invalid_pagination', 'limit must be 1–100'); const cursor = query.cursor || ''; requireValue(cursor.length <= maxCursor, 'invalid_pagination', 'Invalid cursor'); return { limit, cursor }; }
/**
 * Q11: `catalog/works` cursor. `c.` + base64url JSON `[sort, key1, key2 | null, id]`: the last returned row's sort key texts
 * (heat or like count, then the update time; or only the update/publish time) and its id. The first page is an empty cursor or
 * the legacy start `0`; any other numeric offset cursor is refused so a stale offset can never silently skip or repeat works.
 */
const catalogKeyTypes = { new: ['time'], published: ['time'], popular: ['int', 'time'], recommend: ['int', 'time'] } as const;
const catalogTimestamp = /^\d{4,}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?[+-]\d\d(?::\d\d(?::\d\d)?)?$/;
function catalogAfter(cursor: string, sort: keyof typeof catalogKeyTypes) {
    if (cursor === '' || cursor === '0')
        return null;
    const invalid = () => new BusinessError('invalid', 'invalid_pagination', '分页标识无效或已失效，请从第一页重新加载。');
    if (!cursor.startsWith('c.'))
        throw invalid();
    let tuple: unknown;
    try { tuple = JSON.parse(Buffer.from(cursor.slice(2), 'base64url').toString()); }
    catch { throw invalid(); }
    const types = catalogKeyTypes[sort];
    requireValue(Array.isArray(tuple) && tuple.length === 4 && tuple[0] === sort, 'invalid_pagination', '分页标识与排序方式不匹配。');
    const [, first, second, id] = tuple as [string, unknown, unknown, unknown];
    const valid = (value: unknown, type: 'int' | 'time' | undefined) => type === 'int' ? typeof value === 'string' && /^\d{1,10}$/.test(value) && Number(value) <= 2147483647
        : type === 'time' ? typeof value === 'string' && catalogTimestamp.test(value) : value === null;
    requireValue(valid(first, types[0]) && valid(second, types[1]) && typeof id === 'string' && id.length > 0 && id.length <= 180 && !id.includes('\0'),
        'invalid_pagination', '分页标识无效或已失效，请从第一页重新加载。');
    return JSON.stringify(types.length === 2 ? [first, second, id] : [first, id]);
}
function catalogNext(sort: keyof typeof catalogKeyTypes, row: LibraryCard) {
    const { cursor_k1, cursor_k2 } = row as LibraryCard & { cursor_k1: string; cursor_k2: string | null };
    return 'c.' + Buffer.from(JSON.stringify([sort, cursor_k1, catalogKeyTypes[sort].length === 2 ? cursor_k2 : null, row.id])).toString('base64url');
}
export class LibraryService {
    async catalogTags(c: LibraryScope, { account, query, safety }: Pick<Required<LibraryContext>, 'account' | 'query'> & Pick<LibraryContext, 'safety'>) {
        const kind = enumValue(query.kind || '', ['', 'character', 'story'], 'kind');
        safety ||= await c.product.enforce(account, { kind: 'read' });
        const { rows } = await c.library.catalogTags([account.id, kind, safety.youth_enabled], await c.taxonomySnapshot?.());
        return { items: rows };
    }
    async catalogStatus(c: LibraryScope, { account, query, safety }: Pick<Required<LibraryContext>, 'account' | 'query'> & Pick<LibraryContext, 'safety'>) {
        const requested = query.ids;
        requireValue(requested.length <= 100, 'invalid_ids', '一次最多检查100个作品。');
        const ids = [...new Set(requested.map(value => text(value, 'ids', 120, true)))];
        const stats = enumValue(query.stats || '0', ['0', '1'], 'stats') === '1';
        if (!ids.length)
            return { items: [] };
        const { rows } = await c.library.catalogStatus([account.id, ids, safety!.youth_enabled], stats);
        const terms = await c.taxonomySnapshot?.();
        if (terms) for (const row of rows) if (row.content && typeof row.content === 'object')
            row.content = projectTaxonomyContent(terms, String(row.kind), row.content as WorkContent);
        // Missing ids are intentionally indistinguishable from inaccessible works.
        return { items: await withFeatured(c.featured, rows) };
    }
    async workView(c: LibraryScope, context: LibraryContext) {
        const publication = await c.works.publicGet(context.account, context.params[0], false, context.safety);
        const interaction = await this.workInteraction(c, { ...context, publication });
        return { publication: (await withFeatured(c.featured, [publication]))[0], interaction };
    }
    async migrateLegacyLibrary(c: LibraryScope, account: LibraryAccount) {
        await c.library.lockAccount([
            'account:' + account.id,
        ]);
        if ((await c.library.migrationExists([account.id])).rows.length)
            return;
        const saved = await required((await c.library.lockPreferences([account.id])).rows[0]);
        const legacy = saved.preferences?.library || {}, albumIds = new Map<unknown, string>(), report = { albums: 0, collections: 0, skipped: 0 };
        for (const album of Array.isArray(legacy.albums)
            ? legacy.albums.slice(0, 1000)
            : []) {
            if (!album ||
                typeof album.id !== 'string' ||
                typeof album.name !== 'string' ||
                !album.name.trim()) {
                report.skipped++;
                continue;
            }
            const albumId = 'album_legacy_' +
                createHash('sha256')
                    .update(account.id + ':' + album.id)
                    .digest('hex')
                    .slice(0, 32);
            await c.library.migrateAlbum([
                albumId,
                account.id,
                album.name.slice(0, 50),
                String(album.description || '').slice(0, 500),
            ]);
            albumIds.set(album.id, albumId);
            report.albums++;
        }
        for (const item of Array.isArray(legacy.collections)
            ? legacy.collections.slice(0, 5000)
            : []) {
            if (!item || typeof item.contentId !== 'string') {
                report.skipped++;
                continue;
            }
            const work = (await c.library.findLegacyPersonal([account.id, item.contentId])).rows[0];
            const publication = work
                ? null
                : (await c.library.findLegacyPublication([item.contentId, account.id])).rows[0];
            if (!work && !publication) {
                report.skipped++;
                continue;
            }
            const collectionId = 'collection_legacy_' +
                createHash('sha256')
                    .update(account.id + ':' + item.contentId)
                    .digest('hex')
                    .slice(0, 32);
            await c.library.migrateCollection([
                collectionId,
                account.id,
                publication?.id || null,
                work?.id || null,
                albumIds.get(item.albumId) || null,
            ]);
            report.collections++;
        }
        await c.library.recordMigration([account.id, json(report)]);
    }
    async albums(c: LibraryScope, { account, method, body, query }: Pick<Required<LibraryContext>, 'account' | 'method' | 'body' | 'query'>) {
        if (method === 'GET') {
            const { limit, cursor } = pagination(query);
            const rows = (await c.library.albums([account.id, cursor, limit + 1])).rows;
            return page(rows, limit);
        }
        fields(body, ['name', 'description']);
        return (await c.library.createAlbum([
            id('album'),
            account.id,
            text(body.name, 'name', 50, true),
            text(body.description || '', 'description', 500),
        ])).rows[0];
    }
    async albumUpdate(c: LibraryScope, { account, params, method, body }: Pick<Required<LibraryContext>, 'account' | 'params' | 'method' | 'body'>) {
        const album = await required((await c.library.lockAlbum([params[0], account.id])).rows[0]);
        if (method === 'DELETE') {
            fields(body, []);
            await c.library.deleteAlbum([album.id]);
            return { id: album.id, deleted: true, collections_preserved: true };
        }
        fields(body, ['name', 'description']);
        return (await c.library.updateAlbum([
            album.id,
            text(body.name ?? album.name, 'name', 50, true),
            text(body.description ?? album.description, 'description', 500),
        ])).rows[0];
    }
    async collections(c: LibraryScope, { account, method, body, query }: Pick<Required<LibraryContext>, 'account' | 'method' | 'body' | 'query'>) {
        if (method === 'GET') {
            const { limit, cursor } = pagination(query), album = text(query.album_id || '', 'album_id', 120);
            const safety = await c.product.enforce(account);
            const rows = (await c.library.collections([account.id, cursor, album, limit + 1, safety.youth_enabled])).rows;
            return page(await withFeatured(c.featured, rows.map((x) => x.available ? x : { ...x, name: '内容已不可用', cover: null, content: {}, author_name: '', interaction_publication_id: null, heat: 0, like_count: 0, own_like_count: 0, liked: false }), row => row.interaction_publication_id), limit);
        }
        fields(body, ['publication_id', 'work_id', 'album_id']);
        requireValue(!!body.publication_id !== !!body.work_id, 'invalid_collection', 'publication_id与work_id必须二选一。');
        const publication = body.publication_id
            ? await c.product.publication(account, body.publication_id)
            : null;
        if (body.work_id)
            await required((await c.library.ownedWork([body.work_id, account.id])).rows[0]);
        if (body.album_id)
            await required((await c.library.ownedAlbum([body.album_id, account.id])).rows[0]);
        const existing = (await c.library.lockExistingCollection([account.id, body.publication_id || null, body.work_id || null])).rows[0];
        if (existing)
            return (await c.library.moveCollection([existing.id, body.album_id || null])).rows[0];
        const created = (await c.library.createCollection([
            id('collection'),
            account.id,
            body.publication_id || null,
            body.work_id || null,
            body.album_id || null,
        ])).rows[0];
        if (!created)
            return required((await c.library.existingCollection([account.id, body.publication_id || null, body.work_id || null])).rows[0]);
        // Persist the notification in the same transaction as the collection.
        // Replays/concurrent duplicates, own works and private library saves are silent.
        if (publication && publication.account_id !== account.id)
            await c.product.event(publication.account_id, 'collection', publication.id, {
                target_type: 'publication',
                account_id: account.id,
                actor_name: account.display?.name || '一位用户',
                target_name: publication.name,
                target_kind: publication.kind,
            });
        return created;
    }
    async collectionUpdate(c: LibraryScope, { account, params, method, body }: Pick<Required<LibraryContext>, 'account' | 'params' | 'method' | 'body'>) {
        const item = await required((await c.library.lockCollection([params[0], account.id])).rows[0]);
        if (method === 'DELETE') {
            fields(body, []);
            await c.library.deleteCollection([item.id]);
            return { id: item.id, deleted: true };
        }
        fields(body, ['album_id']);
        if (body.album_id)
            await required((await c.library.ownedAlbum([body.album_id, account.id])).rows[0]);
        return (await c.library.moveCollection([item.id, body.album_id || null])).rows[0];
    }
    async history(c: LibraryScope, { account, method, body, query }: Pick<Required<LibraryContext>, 'account' | 'method' | 'body' | 'query'>) {
        if (method === 'POST') {
            fields(body, ['publication_id']);
            await c.product.publication(account, body.publication_id);
            const counted = await c.library.countRead([account.id, body.publication_id]);
            if (counted.rows.length)
                await c.library.incrementReads([body.publication_id]);
            await c.library.expireHistory([account.id]);
            const history = (await c.library.recordHistory([account.id, body.publication_id])).rows[0];
            const stats = (await c.library.historyStats([body.publication_id])).rows[0];
            return {
                ...history,
                ...stats,
                heat: (stats.like_count + stats.read_count) * 100 + stats.heat_seed,
                counted: counted.rows.length > 0,
            };
        }
        const { limit } = pagination(query), offset = historyOffset(query.cursor);
        const safety = await c.product.enforce(account);
        const rows = (await c.library.history([account.id, limit + 1, offset, safety.youth_enabled])).rows;
        return {
            items: await withFeatured(c.featured, rows.slice(0, limit)),
            next_cursor: rows.length > limit ? String(offset + limit) : null,
        };
    }
    async catalogWorks(c: LibraryScope, { account, query, safety }: Pick<Required<LibraryContext>, 'account' | 'query'> & Pick<LibraryContext, 'safety'>) {
        const view = enumValue(query.view || 'full', ['full', 'card'], 'view');
        const { limit, cursor } = pagination(query, 512);
        const q = text(query.q || '', 'q', 100), kind = query.kind || '', category = text(query.category || '', 'category', 120), tag = text(query.tag || '', 'tag', 120), author = text(query.author_id || '', 'author_id', 120);
        enumValue(kind, ['', 'character', 'story'], 'kind');
        const sort = enumValue(query.sort || 'new', ['new', 'popular', 'recommend', 'published'] as const, 'sort');
        const after = catalogAfter(cursor, sort);
        safety ||= await c.product.enforce(account, { kind: 'read' });
        const groups = {
            orientation: ['BG', 'GB', 'GL', 'BL', '全性向', '人外', '其他'],
            preference: ['洁', '不洁', '限左', '限右', '不限左右'],
            gameplay: ['单人卡', '多人卡', '工具卡', '模拟器'],
        };
        const selected = Object.entries(groups).flatMap(([key, options]) => {
            const value = query[key as 'orientation' | 'preference' | 'gameplay' | 'world'];
            return value ? [enumValue(value, options, key)] : [];
        });
        const terms = await c.taxonomySnapshot?.();
        const filter = (type: 'category' | 'tag' | 'world', value: string) => ({
            type, input: value,
            terms: (terms ?? []).filter(term => term.kind === (type === 'world' ? 'category' : type) &&
                (!kind || term.scope === 'all' || term.scope === kind || term.scope_history?.includes(kind as 'character' | 'story')) &&
                (term.id === value || [term.name, ...term.aliases].some(name => name.trim().toLocaleLowerCase() === value.trim().toLocaleLowerCase())))
                .map(term => ({ id: term.id, scopes: [...new Set([term.scope, ...(term.scope_history ?? [])])], values: taxonomyValues(term) })),
        });
        const world = query.world ? terms ? text(query.world, 'world', 120, true) : enumValue(query.world, ['近代现代', '架空历史', '幻想未来', '仙侠古风'], 'world') : '';
        const selectedTags = [...new Set(query.tags)];
        requireValue(selectedTags.length <= 20, 'invalid_tags', '最多选择20个标签。');
        for (const value of selectedTags)
            text(value, 'tags', 120, true);
        const rows = (await c.library.catalogWorks([
            account.id,
            q,
            kind,
            terms ? '' : category,
            terms ? '' : tag,
            author,
            safety.youth_enabled,
            limit + 1,
            after,
            terms ? selected : [...selected, ...(world ? [world] : [])],
            terms ? [] : selectedTags,
        ], sort, view, terms ? [...(category ? [filter('category',category)] : []), ...(world ? [filter('world',world)] : []),
            ...[...(tag ? [tag] : []), ...selectedTags].map(value => filter('tag',value))] : undefined)).rows;
        if (terms) for (const row of rows) if (row.content && typeof row.content === 'object')
            row.content = projectTaxonomyContent(terms, String(row.kind), row.content as WorkContent);
        const items = rows.slice(0, limit), next_cursor = rows.length > limit ? catalogNext(sort, items[items.length - 1]) : null;
        for (const row of items) {
            delete row.cursor_k1;
            delete row.cursor_k2;
        }
        return { items: await withFeatured(c.featured, items), next_cursor };
    }
    async likedWorks(c: LibraryScope, { account, query }: Pick<Required<LibraryContext>, 'account' | 'query'>) {
        const { limit, cursor } = pagination(query), safety = await c.product.enforce(account);
        const rows = (await c.library.likedWorks([account.id, cursor, safety.youth_enabled, limit + 1])).rows;
        return page(await withFeatured(c.featured, rows), limit);
    }
    async workInteraction(c: LibraryScope, { account, params, safety, publication }: Pick<Required<LibraryContext>, 'account' | 'params'> & Pick<LibraryContext, 'safety' | 'publication'>) {
        if (!publication)
            await c.product.publication(account, params[0], { safety, metadataOnly: true });
        const result = (await c.library.interaction([account.id, params[0]])).rows[0];
        return {
            liked: result.liked,
            own_count: result.own_like_count,
            collected: result.collected,
            counts: {
                likes: result.likes,
                collections: result.collections,
                comments: result.comments,
            },
            heat: (result.likes + result.read_count) * 100 + result.heat_seed,
            read_count: result.read_count,
            heat_seed: result.heat_seed,
        };
    }
    workLike(c: LibraryScope, context: LibraryContext) {
        return c.social.like(context, 'publication', context.params[0]);
    }
    workComments(c: LibraryScope, context: LibraryContext) {
        return c.social.comments(context, 'publication', context.params[0]);
    }
    async author(c: LibraryScope, { account, params, query, safety }: Pick<Required<LibraryContext>, 'account' | 'params' | 'query'> & Pick<LibraryContext, 'safety'>) {
        const publications = enumValue(query.publications || '1', ['0', '1'], 'publications') === '1';
        const author = await c.product.account(params[0]);
        requireValue(!(await c.product.blocked(account.id, author.id)), 'not_found', '用户不可见。', 'missing');
        const counts = (await c.library.authorCounts([author.id, account.id])).rows[0];
        const filtered = { ...query, author_id: author.id };
        return {
            id: author.id,
            name: author.display.name || '',
            avatar: author.display.avatar || '',
            bio: author.display.bio || '',
            ...counts,
            ...(publications ? { publications: await this.catalogWorks(c, { account, query: filtered, safety }) } : {}),
        };
    }
}
