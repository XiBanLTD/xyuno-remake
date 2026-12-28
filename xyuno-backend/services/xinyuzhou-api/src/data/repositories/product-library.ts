import type { TaxonomyTerm } from '../../business/ports/taxonomy.js';
// Bind unvalidated legacy inputs and pre-serialized JSON without a column encoder.
// Keep undefined as PostgreSQL NULL; typed values below are validated primitives only.
import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as M from '../../business/ports/product-library.js';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
import { pgResult } from '../pg-results.js';
import { publicationHeatSql } from './product-featured.js';
// The headline tags and paginated list share exactly the same public scope.
// Only parameter positions differ; these indices are constants in this module.
const catalogVisibility = (youth: number) => `p.visibility='public' AND p.moderation_status='approved' AND a.product_status='active'
  AND ($${youth}::boolean=false OR (p.age_rating='general' AND p.kind='character'))
  AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$1 AND b.target_id=p.account_id) OR (b.target_id=$1 AND b.account_id=p.account_id)))`;
function statement(source: string, values: readonly unknown[]): SQL { return sql.join(source.split(/(\$\d+)/g).map(piece => /^\$\d+$/.test(piece) ? sql `${sql.param(values[Number(piece.slice(1)) - 1])}` : sql.raw(piece)), sql.raw('')); }
export class PgLibraryRepository implements M.LibraryRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.connection, run); }
    private async run<T extends Record<string, unknown>>(query: SQL) { if (this.connection instanceof Database) {
        const client = await this.connection.connect();
        try {
            return pgResult(await drizzle({ client }).execute<T>(query));
        }
        catch (error) {
            throw databaseError(error, 'query');
        }
        finally {
            client.release();
        }
    } return pgResult(await drizzle({ client: this.connection }).execute<T>(query)); }
    catalogTags(values: [
        accountId: string,
        kind: string,
        youth: boolean
    ], terms: TaxonomyTerm[] = []) {
        const mapping = terms.filter(term => term.kind === 'tag').flatMap(term => [...new Set([term.scope, ...(term.scope_history ?? [])])].flatMap(scope => [term.id, term.name, ...term.aliases].map(value => ({ value, id: term.id, name: term.name, scope }))));
        return this.run<{
            tag: string;
            count: number;
        }> (statement(`SELECT COALESCE(m.name,t.value) AS tag,count(DISTINCT p.id)::integer AS count
      FROM shared_works p JOIN accounts a ON a.id=p.account_id
      CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.catalog_card->'tags')='array' THEN p.catalog_card->'tags' ELSE '[]'::jsonb END) t(value)
      LEFT JOIN LATERAL (SELECT names.name FROM jsonb_to_recordset($4::jsonb) names(value text,id text,name text,scope text)
        WHERE lower(btrim(names.value))=lower(btrim(t.value)) AND (names.scope='all' OR names.scope=p.kind)
        AND (NOT p.content ? 'tag_ids' OR p.content->'tag_ids' ? names.id) LIMIT 1) m ON true
      WHERE ${catalogVisibility(3)} AND ($2='' OR p.kind=$2)
      AND length(btrim(t.value))>0
      GROUP BY COALESCE(m.name,t.value) ORDER BY count DESC,COALESCE(m.name,t.value) COLLATE "C" LIMIT 7`, [...values,JSON.stringify(mapping)]));
    }
    catalogStatus(values: [
        accountId: string,
        ids: string[],
        youth: boolean
    ], stats: boolean) {
        return this.run<M.LibraryCard>(statement(`
      SELECT p.id,p.account_id AS author_id,p.kind,p.name,(p.catalog_card || jsonb_strip_nulls(jsonb_build_object('category_ids',p.content->'category_ids','tag_ids',p.content->'tag_ids'))) AS content,p.revision,p.updated_at,p.published_at,
        COALESCE(p.author_name,a.display->>'name') AS author_name${stats ? `,
        COALESCE(pw.multiplier_bps,10000)::integer AS push_multiplier_bps,
        ${publicationHeatSql("(SELECT sum(l.like_count) FROM product_likes l WHERE l.target_type='publication' AND l.target_id=p.id)")} AS heat` : ''}
      FROM shared_works p JOIN accounts a ON a.id=p.account_id
      LEFT JOIN publication_push_weights pw ON pw.publication_id=p.id AND (pw.expires_at IS NULL OR pw.expires_at>now())
      WHERE p.id=ANY($2::text[]) AND ${catalogVisibility(3)} ORDER BY p.id`, values));
    }
    lockAccount(values: [
        key: string
    ]) { return this.run<Record<string, unknown>>(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', values)); }
    migrationExists(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.productMigrations).where(sql`${tables.productMigrations.account_id}=${sql.param(values[0])} AND ${tables.productMigrations.name}='library-v1'`))); }
    lockPreferences(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ preferences: tables.accounts.preferences }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])}`).for("update"))); }
    migrateAlbum(values: [
        id: string,
        accountId: string,
        name: string,
        description: string
    ]) { return this.query(async orm => orm.insert(tables.productAlbums).values({ id: values[0], account_id: values[1], name: values[2], description: values[3] }).onConflictDoNothing({target:[tables.productAlbums.id]}).execute()); }
    findLegacyPersonal(values: [
        accountId: string,
        reference: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.personalWorks.id }).from(tables.personalWorks).where(sql`${tables.personalWorks.account_id}=${sql.param(values[0])} AND (${tables.personalWorks.id}=${sql.param(values[1])} OR ${tables.personalWorks.client_ref}=${sql.param(values[1])})`).limit(1))); }
    findLegacyPublication(values: [
        id: string,
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.sharedWorks.id }).from(tables.sharedWorks).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])} AND (${tables.sharedWorks.account_id}=${sql.param(values[1])} OR (${tables.sharedWorks.visibility}<>'private' AND ${tables.sharedWorks.moderation_status}='approved'))`))); }
    migrateCollection(values: [
        id: string,
        accountId: string,
        publicationId: string | null,
        workId: string | null,
        albumId: string | null
    ]) { return this.query(async orm => orm.insert(tables.productCollections).values({ id: values[0], account_id: values[1], publication_id: values[2], work_id: values[3], album_id: values[4] }).onConflictDoNothing().execute()); }
    recordMigration(values: [
        accountId: string,
        report: string
    ]) { return this.query(async orm => orm.insert(tables.productMigrations).values({ account_id: values[0], name: sql`'library-v1'`, report: sql`${sql.param(values[1])}` }).execute()); }
    albums(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]) {
        return this.run<M.LibraryAlbum>(statement(`SELECT a.*,(SELECT count(*)::integer FROM product_collections x WHERE x.album_id=a.id AND x.account_id=$1) AS item_count
        FROM product_albums a WHERE a.account_id=$1 AND a.id>$2 ORDER BY a.id LIMIT $3`, values));
    }
    createAlbum(values: [
        id: string,
        accountId: string,
        name: string,
        description: string
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productAlbums).values({ id: values[0], account_id: values[1], name: values[2], description: values[3] }).returning())); }
    lockAlbum(values: [
        id: string,
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productAlbums).where(sql`${tables.productAlbums.id}=${sql.param(values[0])} AND ${tables.productAlbums.account_id}=${sql.param(values[1])}`).for("update"))); }
    deleteAlbum(values: [
        id: string
    ]) { return this.query(async orm => orm.delete(tables.productAlbums).where(sql`${tables.productAlbums.id}=${sql.param(values[0])}`).execute()); }
    updateAlbum(values: [
        id: string,
        name: string,
        description: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productAlbums).set({ name: values[1], description: values[2], updated_at: sql`now()` }).where(sql`${tables.productAlbums.id}=${sql.param(values[0])}`).returning())); }
    collections(values: [
        accountId: string,
        cursor: string,
        album: string,
        limit: number,
        youth: boolean
    ]) {
        return this.run<M.LibraryCollectionCard>(statement(`SELECT x.*,COALESCE(p.name,w.name) AS name,COALESCE(p.kind,w.kind) AS kind,
        COALESCE(p.content->>'cover',w.content->>'cover') AS cover,
        COALESCE(p.id,wp.id) AS interaction_publication_id,
        COALESCE(to_jsonb(p)->>'author_name',to_jsonb(wp)->>'author_name',pa.display->>'name',wpa.display->>'name',wa.display->>'name','创作者') AS author_name,
        COALESCE(likes.total,0)::integer AS like_count,COALESCE(likes.own,0)::integer AS own_like_count,
        (COALESCE(likes.own,0)>0) AS liked,
        CASE WHEN COALESCE(p.id,wp.id) IS NOT NULL THEN
          ((COALESCE(likes.total,0)+COALESCE(p.read_count,wp.read_count,0))*100+COALESCE(p.heat_seed,wp.heat_seed,500))::integer
          ELSE 0 END AS heat,
        jsonb_build_object('cover',COALESCE(p.content,w.content)->'cover',
          'imageId',COALESCE(p.content,w.content)->'imageId',
          'artwork',jsonb_build_object('cover',COALESCE(p.content,w.content)->'artwork'->'cover','holo',COALESCE(p.content,w.content)->'artwork'->'holo'),
          'subtitle',COALESCE(p.content,w.content)->'subtitle',
          'introduction',COALESCE(p.content,w.content)->'introduction',
          'tags',COALESCE(p.content,w.content)->'tags') AS content,
        CASE WHEN x.work_id IS NOT NULL THEN w.id IS NOT NULL ELSE p.id IS NOT NULL AND pa.product_status='active'
          AND (p.account_id=$1 OR (p.visibility<>'private' AND p.moderation_status='approved'))
          AND ($5::boolean=false OR (p.age_rating='general' AND p.kind='character' AND p.moderation_status='approved'))
          AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$1 AND b.target_id=p.account_id) OR (b.target_id=$1 AND b.account_id=p.account_id))) END AS available
        FROM product_collections x LEFT JOIN shared_works p ON p.id=x.publication_id LEFT JOIN accounts pa ON pa.id=p.account_id LEFT JOIN personal_works w ON w.id=x.work_id AND w.account_id=$1
        LEFT JOIN accounts wa ON wa.id=w.account_id
        LEFT JOIN LATERAL (
          SELECT sp.* FROM shared_works sp JOIN accounts sa ON sa.id=sp.account_id
          WHERE x.work_id IS NOT NULL AND (sp.id=w.source_publication_id OR (sp.source_work_id=w.id AND sp.account_id=$1))
            AND sa.product_status='active' AND sp.moderation_status='approved' AND sp.visibility<>'private'
            AND ($5::boolean=false OR (sp.age_rating='general' AND sp.kind='character'))
            AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$1 AND b.target_id=sp.account_id) OR (b.target_id=$1 AND b.account_id=sp.account_id)))
          ORDER BY sp.updated_at DESC,sp.id LIMIT 1
        ) wp ON true
        LEFT JOIN accounts wpa ON wpa.id=wp.account_id
        LEFT JOIN LATERAL (
          SELECT sum(l.like_count) AS total,sum(l.like_count) FILTER (WHERE l.account_id=$1) AS own
          FROM product_likes l WHERE l.target_type='publication' AND l.target_id=COALESCE(p.id,wp.id)
        ) likes ON true
        WHERE x.account_id=$1 AND x.id>$2 AND ($3='' OR x.album_id=$3) ORDER BY x.id LIMIT $4`, values));
    }
    ownedWork(values: [
        id: unknown,
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.personalWorks.id }).from(tables.personalWorks).where(sql`${tables.personalWorks.id}=${sql.param(values[0])} AND ${tables.personalWorks.account_id}=${sql.param(values[1])}`))); }
    ownedAlbum(values: [
        id: unknown,
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.productAlbums.id }).from(tables.productAlbums).where(sql`${tables.productAlbums.id}=${sql.param(values[0])} AND ${tables.productAlbums.account_id}=${sql.param(values[1])}`))); }
    lockExistingCollection(values: [
        accountId: string,
        publicationId: unknown,
        workId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productCollections).where(sql`${tables.productCollections.account_id}=${sql.param(values[0])} AND (${tables.productCollections.publication_id}=${sql.param(values[1])} OR ${tables.productCollections.work_id}=${sql.param(values[2])})`).for("update"))); }
    moveCollection(values: [
        id: string,
        albumId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productCollections).set({ album_id: sql`${sql.param(values[1])}` }).where(sql`${tables.productCollections.id}=${sql.param(values[0])}`).returning())); }
    createCollection(values: [
        id: string,
        accountId: string,
        publicationId: unknown,
        workId: unknown,
        albumId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productCollections).values({ id: values[0], account_id: values[1], publication_id: sql`${sql.param(values[2])}`, work_id: sql`${sql.param(values[3])}`, album_id: sql`${sql.param(values[4])}` }).onConflictDoNothing().returning())); }
    existingCollection(values: [
        accountId: string,
        publicationId: unknown,
        workId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productCollections).where(sql`${tables.productCollections.account_id}=${sql.param(values[0])} AND (${tables.productCollections.publication_id}=${sql.param(values[1])} OR ${tables.productCollections.work_id}=${sql.param(values[2])})`))); }
    lockCollection(values: [
        id: string,
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productCollections).where(sql`${tables.productCollections.id}=${sql.param(values[0])} AND ${tables.productCollections.account_id}=${sql.param(values[1])}`).for("update"))); }
    deleteCollection(values: [
        id: string
    ]) { return this.query(async orm => orm.delete(tables.productCollections).where(sql`${tables.productCollections.id}=${sql.param(values[0])}`).execute()); }
    countRead(values: [
        accountId: string,
        publicationId: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.productReadReceipts).values({ account_id: values[0], publication_id: sql`${sql.param(values[1])}` }).onConflictDoUpdate({ target: [tables.productReadReceipts.account_id,tables.productReadReceipts.publication_id], set: { counted_at: sql`now()` }, setWhere: sql`product_read_receipts.counted_at<=now()-interval '30 minutes'` }).returning({ publication_id: tables.productReadReceipts.publication_id })));
    }
    incrementReads(values: [
        id: unknown
    ]) { return this.query(async orm => orm.update(tables.sharedWorks).set({ read_count: sql`${tables.sharedWorks.read_count}+1` }).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])}`).execute()); }
    expireHistory(values: [
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.productHistory).where(sql`${tables.productHistory.account_id}=${sql.param(values[0])} AND ${tables.productHistory.seen_at}<now()-interval '7 days'`).execute()); }
    recordHistory(values: [
        accountId: string,
        publicationId: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.productHistory).values({ account_id: values[0], publication_id: sql`${sql.param(values[1])}` }).onConflictDoUpdate({ target: [tables.productHistory.account_id,tables.productHistory.publication_id], set: { seen_at: sql`now()` } }).returning()));
    }
    historyStats(values: [
        id: unknown
    ]) {
        return this.run<M.LibraryStats>(statement(`SELECT COALESCE(read_count,0)::integer AS read_count,
                COALESCE(heat_seed,500)::integer AS heat_seed,
                COALESCE((SELECT sum(like_count) FROM product_likes
                  WHERE target_type='publication' AND target_id=$1),0)::integer AS like_count
           FROM shared_works WHERE id=$1`, values));
    }
    history(values: [
        accountId: string,
        limit: number,
        offset: number,
        youth: boolean
    ]) {
        return this.run<M.LibraryCard>(statement(`SELECT h.publication_id AS id,h.seen_at,p.name,p.kind,p.content->>'cover' AS cover
      FROM product_history h JOIN shared_works p ON p.id=h.publication_id JOIN accounts pa ON pa.id=p.account_id WHERE h.account_id=$1 AND h.seen_at>=now()-interval '7 days'
      AND pa.product_status='active' AND (p.account_id=$1 OR (p.visibility<>'private' AND p.moderation_status='approved'))
      AND ($4::boolean=false OR (p.age_rating='general' AND p.kind='character' AND p.moderation_status='approved'))
      AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$1 AND b.target_id=p.account_id) OR (b.target_id=$1 AND b.account_id=p.account_id)))
      ORDER BY h.seen_at DESC,h.publication_id LIMIT $2 OFFSET $3`, values));
    }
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
    ], sort: string, view: string, taxonomy?: M.TaxonomyCatalogFilter[]) {
        // discovery score; expired or absent weights fall back to 1.0x. Keep the
        // complete formula in SQL so pagination and the client use one ranking:
        // ((cumulative likes + counted reads) * 100 + seed) * multiplier.
        const likes = "(SELECT sum(l.like_count) FROM product_likes l WHERE l.target_type='publication' AND l.target_id=p.id)";
        const heat = publicationHeatSql(likes);
        // Q11: keyset paging. Only the sort keys are computed for every matching work (and only when the sort uses them);
        // the card columns (counts, heat, ...) are computed for the returned page alone. $9 is the previous page's last
        // row as a JSON array [key1, key2|null, id] of text values (microsecond timestamps survive as text).
        const keys = sort === 'recommend' ? [{ expr: heat, type: 'integer' }, { expr: 'p.updated_at', type: 'timestamptz' }]
            : sort === 'popular' ? [{ expr: `COALESCE(${likes},0)::integer`, type: 'integer' }, { expr: 'p.updated_at', type: 'timestamptz' }]
                : sort === 'published' ? [{ expr: 'COALESCE(p.published_at,p.created_at)', type: 'timestamptz' }]
                    : [{ expr: 'p.updated_at', type: 'timestamptz' }];
        const keyNames = keys.map((_, index) => 'k' + (index + 1));
        const after = keys.map((key, index) => `${keyNames[index]}=(($9::jsonb)->>${index})::${key.type}`);
        const before = keys.map((key, index) => `${keyNames[index]}<(($9::jsonb)->>${index})::${key.type}`);
        const keyset = keys.map((_, index) => `(${[...after.slice(0, index), before[index]].join(' AND ')})`);
        keyset.push(`(${[...after, `id>(($9::jsonb)->>${keys.length})`].join(' AND ')})`);
        const order = keyNames.map(name => name + ' DESC,').join('');
        return this.run<M.LibraryCard>(statement(`WITH keyed AS ${keys.length > 1 ? 'MATERIALIZED ' : ''}(SELECT p.id,${keys.map((key, index) => `${key.expr} AS ${keyNames[index]}`).join(',')}
      FROM shared_works p JOIN accounts a ON a.id=p.account_id
      LEFT JOIN publication_push_weights pw ON pw.publication_id=p.id AND (pw.expires_at IS NULL OR pw.expires_at>now())
      WHERE ${catalogVisibility(7)}
      AND ($2='' OR p.name ILIKE '%' || $2 || '%' OR p.catalog_card->>'introduction' ILIKE '%' || $2 || '%' OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(COALESCE(p.catalog_card->'tags','[]')) t(value) WHERE t.value ILIKE '%' || $2 || '%'))
      AND ($3='' OR p.kind=$3) AND ($4='' OR p.catalog_card->'categories' ? $4) AND ($5='' OR p.catalog_card->'tags' ? $5) AND ($6='' OR p.account_id=$6)
      AND (cardinality($10::text[])=0 OR ((COALESCE(p.catalog_card->'categories','[]') || COALESCE(p.catalog_card->'tags','[]') ||
        jsonb_build_array(CASE COALESCE(p.catalog_card->>'cardType','single') WHEN 'single' THEN '单人卡' WHEN 'multi' THEN '多人卡' WHEN 'tool' THEN '工具卡' WHEN 'simulator' THEN '模拟器' ELSE '故事卡' END)) ?& $10::text[]))
      AND (cardinality($11::text[])=0 OR (COALESCE(p.catalog_card->'tags','[]') ?& $11::text[]))
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements($12::jsonb) criterion WHERE NOT EXISTS(
        SELECT 1 FROM (VALUES ('category','categories','category_ids'),('tag','tags','tag_ids')) fields(kind,names,refs)
        WHERE (criterion->>'type'=fields.kind OR criterion->>'type'='world') AND (
          EXISTS(SELECT 1 FROM jsonb_array_elements_text(COALESCE(p.catalog_card->fields.names,'[]')) saved(value)
            WHERE lower(btrim(saved.value))=lower(btrim(criterion->>'input')))
          OR EXISTS(SELECT 1 FROM jsonb_array_elements(criterion->'terms') term
            WHERE ((term->'scopes') ? 'all' OR (term->'scopes') ? p.kind) AND (
              COALESCE(p.content->fields.refs,'[]') ? (term->>'id')
              OR (NOT p.content ? fields.refs AND EXISTS(
                SELECT 1 FROM jsonb_array_elements_text(COALESCE(p.catalog_card->fields.names,'[]')) saved(value),
                  jsonb_array_elements_text(term->'values') choice(value)
                WHERE lower(btrim(saved.value))=lower(btrim(choice.value)))))))))),
      page AS (SELECT * FROM keyed WHERE $9::jsonb IS NULL OR ${keyset.join(' OR ')} ORDER BY ${order}id LIMIT $8)
      SELECT p.id,p.account_id AS author_id,p.kind,p.name,${view === 'card' ? "(p.catalog_card || jsonb_strip_nulls(jsonb_build_object('category_ids',p.content->'category_ids','tag_ids',p.content->'tag_ids')))" : 'p.content'} AS content,p.revision,p.updated_at,p.published_at,p.age_rating,COALESCE(p.author_name,a.display->>'name') AS author_name,
      p.read_count::double precision AS read_count,p.heat_seed,COALESCE(pw.multiplier_bps,10000)::integer AS push_multiplier_bps,${heat} AS heat,
      (SELECT COALESCE(sum(l.like_count),0)::integer FROM product_likes l WHERE l.target_type='publication' AND l.target_id=p.id) AS like_count,
      COALESCE((SELECT l.like_count FROM product_likes l WHERE l.account_id=$1 AND l.target_type='publication' AND l.target_id=p.id),0) AS own_like_count,
      EXISTS(SELECT 1 FROM product_likes l WHERE l.account_id=$1 AND l.target_type='publication' AND l.target_id=p.id) AS liked,
      (SELECT count(*)::integer FROM product_collections x WHERE x.publication_id=p.id) AS collection_count,
      (SELECT count(*)::integer FROM product_comments x WHERE x.target_type='publication' AND x.target_id=p.id AND x.status='active') AS comment_count,
      page.k1::text AS cursor_k1,${keys.length > 1 ? 'page.k2::text' : 'NULL::text'} AS cursor_k2
      FROM page JOIN shared_works p ON p.id=page.id JOIN accounts a ON a.id=p.account_id
      LEFT JOIN publication_push_weights pw ON pw.publication_id=p.id AND (pw.expires_at IS NULL OR pw.expires_at>now())
      ORDER BY ${keyNames.map(name => 'page.' + name + ' DESC,').join('')}p.id`, [...values, JSON.stringify(taxonomy ?? [])]));
    }
    likedWorks(values: [
        accountId: string,
        cursor: string,
        youth: boolean,
        limit: number
    ]) {
        return this.run<M.LibraryCard>(statement(`SELECT p.id,p.kind,p.name,p.content,p.account_id AS author_id,COALESCE(p.author_name,a.display->>'name') AS author_name,l.created_at AS liked_at
      FROM product_likes l JOIN shared_works p ON p.id=l.target_id JOIN accounts a ON a.id=p.account_id
      WHERE l.account_id=$1 AND l.target_type='publication' AND p.visibility IN ('public','unlisted') AND p.moderation_status='approved'
      AND a.product_status='active' AND p.id>$2 AND ($3::boolean=false OR (p.age_rating='general' AND p.kind='character'))
      AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$1 AND b.target_id=p.account_id) OR (b.target_id=$1 AND b.account_id=p.account_id)))
      ORDER BY p.id LIMIT $4`, values));
    }
    interaction(values: [
        accountId: string,
        id: string
    ]) {
        return this.run<M.LibraryInteraction>(statement(`SELECT EXISTS(SELECT 1 FROM product_likes WHERE account_id=$1 AND target_type='publication' AND target_id=$2) AS liked,
      EXISTS(SELECT 1 FROM product_collections WHERE account_id=$1 AND publication_id=$2) AS collected,
      COALESCE((SELECT like_count FROM product_likes WHERE account_id=$1 AND target_type='publication' AND target_id=$2),0) AS own_like_count,
      (SELECT COALESCE(sum(like_count),0)::integer FROM product_likes WHERE target_type='publication' AND target_id=$2) AS likes,
      (SELECT count(*)::integer FROM product_collections WHERE publication_id=$2) AS collections,
      (SELECT count(*)::integer FROM product_comments WHERE target_type='publication' AND target_id=$2 AND status='active') AS comments,
      COALESCE((SELECT read_count FROM shared_works WHERE id=$2),0)::integer AS read_count,
      COALESCE((SELECT heat_seed FROM shared_works WHERE id=$2),500)::integer AS heat_seed`, values));
    }
    authorCounts(values: [
        authorId: string,
        accountId: string
    ]) {
        return this.run<M.LibraryCounts>(statement(`SELECT
      (SELECT count(*)::integer FROM product_relations WHERE target_id=$1 AND kind='follow') AS followers,
      (SELECT count(*)::integer FROM product_relations WHERE account_id=$1 AND kind='follow') AS following,
      (SELECT count(*)::integer FROM shared_works WHERE account_id=$1 AND visibility='public' AND moderation_status='approved') AS works,
      EXISTS(SELECT 1 FROM product_creators WHERE account_id=$1 AND status='approved') AS creator,
      EXISTS(SELECT 1 FROM product_relations WHERE account_id=$2 AND target_id=$1 AND kind='follow') AS followed`, values));
    }
}
