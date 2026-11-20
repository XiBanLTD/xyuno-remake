import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc, getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { pgResult } from '../pg-results.js';
import type { WorksRepository, Work, Publication, PublicWork, VisiblePublication, DraftRow, Preferences } from '../../business/ports/works.js';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
function statement(source: string, values: readonly unknown[]): SQL {
    const pieces = source.split(/(\$\d+)/g);
    return sql.join(pieces.map(piece => /^\$\d+$/.test(piece) ? sql `${sql.param(values[Number(piece.slice(1)) - 1])}` : sql.raw(piece)), sql.raw(''));
}
export class PgWorksRepository implements WorksRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.connection, run); }
    private async run<T extends Record<string, unknown>>(query: SQL) {
        if (this.connection instanceof Database) {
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
        }
        return pgResult(await drizzle({ client: this.connection }).execute<T>(query));
    }
    listPersonal(values: [
        accountId: string,
        cursor: string,
        kind: string | null,
        limit: number
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.personalWorks).where(sql`${tables.personalWorks.account_id}=${sql.param(values[0])} AND ${tables.personalWorks.id}>${sql.param(values[1])} AND (${sql.param(values[2])}::text IS NULL OR ${tables.personalWorks.kind}=${sql.param(values[2])})`).orderBy(asc(tables.personalWorks.id)).limit(values[3]))); }
    createPersonal(values: [
        id: string,
        accountId: string,
        kind: string,
        name: string,
        content: string,
        clientRef: string | null
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.personalWorks).values({ id: values[0], account_id: values[1], kind: values[2], name: values[3], content: sql`${sql.param(values[4])}`, client_ref: values[5] }).returning())); }
    updatePersonal(values: [
        id: string,
        accountId: string,
        name: string,
        content: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.personalWorks).set({ name: values[2], content: sql`${sql.param(values[3])}`, revision: sql`${tables.personalWorks.revision}+1`, updated_at: sql`now()` }).where(sql`${tables.personalWorks.id}=${sql.param(values[0])} AND ${tables.personalWorks.account_id}=${sql.param(values[1])}`).returning())); }
    lockSourcePublicationIds(values: [
        accountId: string,
        workId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.sharedWorks.id }).from(tables.sharedWorks).where(sql`${tables.sharedWorks.account_id}=${sql.param(values[0])} AND ${tables.sharedWorks.source_work_id}=${sql.param(values[1])}`).orderBy(asc(tables.sharedWorks.id)).for("update"))); }
    retentionCandidates(values: [
        accountId: string
    ]) {
        return this.run<DraftRow>(statement(`
        SELECT w.id,w.client_ref,w.updated_at FROM personal_works w
        WHERE w.account_id=$1 AND w.kind='character'
          AND w.source_publication_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM shared_works p WHERE p.account_id=w.account_id
            AND p.source_work_id=w.id AND p.visibility IN ('public','unlisted'))
          AND NOT EXISTS (SELECT 1 FROM product_reviews r WHERE r.account_id=w.account_id
            AND r.work_id=w.id AND r.status='pending')
          AND COALESCE((SELECT r.status FROM product_reviews r WHERE r.account_id=w.account_id
            AND r.work_id=w.id ORDER BY r.created_at DESC,r.source_revision DESC,r.id DESC LIMIT 1),'cancelled') <> 'rejected'
        ORDER BY w.updated_at DESC,w.id ASC
      `, values));
    }
    accountPreferences(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ preferences: tables.accounts.preferences }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])}`))); }
    personalOrigins(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.personalWorks.id, client_ref: tables.personalWorks.client_ref, source_publication_id: tables.personalWorks.source_publication_id }).from(tables.personalWorks).where(sql`${tables.personalWorks.account_id}=${sql.param(values[0])}`))); }
    castReferences(values: [
        accountId: string,
        workId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.personalWorks.id }).from(tables.personalWorks).where(sql`${tables.personalWorks.account_id}=${sql.param(values[0])} AND ${tables.personalWorks.id}<>${sql.param(values[1])} AND ${tables.personalWorks.content}->'castIds' ? ${sql.param(values[1])}`).limit(1))); }
    lockSourcePublications(values: [
        accountId: string,
        workId: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.sharedWorks.id, revision: tables.sharedWorks.revision }).from(tables.sharedWorks).where(sql`${tables.sharedWorks.account_id}=${sql.param(values[0])} AND ${tables.sharedWorks.source_work_id}=${sql.param(values[1])}`).orderBy(asc(tables.sharedWorks.id)).for("update"))); }
    deleteLikeNotifications(values: [
        id: string
    ]) { return this.query(async orm => orm.delete(tables.productLikeNotifications).where(sql`${tables.productLikeNotifications.target_id}=${sql.param(values[0])}`).execute()); }
    withdrawPublication(values: [
        id: string
    ]) { return this.query(async orm => orm.update(tables.sharedWorks).set({ visibility: sql`'private'`, revision: sql`${tables.sharedWorks.revision}+1`, updated_at: sql`now()` }).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])}`).execute()); }
    deleteWorkReferences(values: [
        accountId: string,
        id: string
    ]) { return this.query(async orm => orm.delete(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='work' AND ${tables.assetReferences.resource_id}=${sql.param(values[1])}`).execute()); }
    deletePersonal(values: [
        id: string,
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.personalWorks).where(sql`${tables.personalWorks.id}=${sql.param(values[0])} AND ${tables.personalWorks.account_id}=${sql.param(values[1])}`).execute()); }
    createPublication(values: [
        id: string,
        accountId: string,
        workId: unknown,
        kind: string,
        name: string,
        content: string,
        visibility: string,
        authorName: string | null
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.sharedWorks).values({ id: values[0], account_id: values[1], source_work_id: sql`${sql.param(values[2])}`, kind: values[3], name: values[4], content: sql`${sql.param(values[5])}`, visibility: values[6], author_name: values[7] }).returning())); }
    lockAuthorProfile(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ display: tables.accounts.display, freeze_publication_author: tables.accounts.freeze_publication_author }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])}`).for("share"))); }
    freezeWorkAuthor(values: [
        id: unknown,
        name: string
    ]) { return this.query(async orm => orm.update(tables.personalWorks).set({ author_name: values[1] }).where(sql`${tables.personalWorks.id}=${sql.param(values[0])}`).execute()); }
    freezePublicationAuthor(values: [
        id: string,
        name: string
    ]) { return this.query(async orm => orm.update(tables.sharedWorks).set({ author_name: values[1] }).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])}`).execute()); }
    cancelPendingReviews(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productReviews).set({ status: sql`'cancelled'`, reason: sql`'作者撤回'`, decided_at: sql`now()` }).where(sql`${tables.productReviews.publication_id}=${sql.param(values[0])} AND ${tables.productReviews.status}='pending'`).returning({ id: tables.productReviews.id }))); }
    deletePublicationReferences(values: [
        accountId: string,
        id: string
    ]) { return this.query(async orm => orm.delete(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='publication' AND ${tables.assetReferences.resource_id}=${sql.param(values[1])}`).execute()); }
    withdrawAndReturn(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.sharedWorks).set({ visibility: sql`'private'`, revision: sql`${tables.sharedWorks.revision}+1`, updated_at: sql`now()` }).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])}`).returning())); }
    updatePublication(values: [
        id: string,
        accountId: string,
        visibility: string,
        content: string,
        name: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.sharedWorks).set({ visibility: values[2], content: sql`${sql.param(values[3])}`, name: values[4], revision: sql`${tables.sharedWorks.revision}+1`, updated_at: sql`now()` }).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])} AND ${tables.sharedWorks.account_id}=${sql.param(values[1])}`).returning())); }
    discoverModerated(values: [
        cursor: string,
        query: string,
        limit: number,
        youth: boolean,
        accountId: string
    ]) {
        return this.run<PublicWork>(statement(`SELECT p.id,p.kind,p.name,p.content,p.revision,p.updated_at,p.account_id AS author_id,COALESCE(p.author_name,a.display->>'name') AS author_name
        FROM shared_works p JOIN accounts a ON a.id=p.account_id WHERE p.visibility='public' AND p.moderation_status='approved'
        AND a.product_status='active' AND p.id>$1 AND ($2='' OR p.name ILIKE '%'||$2||'%')
        AND ($4::boolean=false OR (p.age_rating='general' AND p.kind='character'))
        AND NOT EXISTS(SELECT 1 FROM product_relations b WHERE b.kind='block' AND ((b.account_id=$5 AND b.target_id=p.account_id) OR (b.target_id=$5 AND b.account_id=p.account_id)))
        ORDER BY p.id LIMIT $3`, values));
    }
    discoverPublic(values: [
        cursor: string,
        query: string,
        limit: number
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ id: alias(tables.sharedWorks,"p").id, kind: alias(tables.sharedWorks,"p").kind, name: alias(tables.sharedWorks,"p").name, content: alias(tables.sharedWorks,"p").content, revision: alias(tables.sharedWorks,"p").revision, updated_at: alias(tables.sharedWorks,"p").updated_at, author_name: sql<string | null>`COALESCE(${alias(tables.sharedWorks,"p").author_name},${alias(tables.accounts,"a").display}->>'name')`.as("author_name") }).from(alias(tables.sharedWorks,"p")).innerJoin(alias(tables.accounts,"a"), sql`${alias(tables.accounts,"a").id}=${alias(tables.sharedWorks,"p").account_id}`).where(sql`${alias(tables.sharedWorks,"p").visibility}='public' AND ${alias(tables.sharedWorks,"p").id}>${sql.param(values[0])}
      AND (${sql.param(values[1])}='' OR ${alias(tables.sharedWorks,"p").name} ILIKE '%' || ${sql.param(values[1])} || '%')`).orderBy(sql`${alias(tables.sharedWorks,"p").id}`).limit(values[2])));
    }
    lockPublication(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.sharedWorks.id }).from(tables.sharedWorks).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])}`).for("share"))); }
    findVisiblePublication(values: [
        id: string,
        accountId: string
    ], lock: boolean) { return this.query(async orm => { const t=tables.sharedWorks; const q=orm.select({id:t.id,kind:t.kind,name:t.name,content:t.content,revision:t.revision,visibility:t.visibility,account_id:t.account_id}).from(t).where(sql`${t.id}=${values[0]} AND (${t.visibility} IN ('public','unlisted') OR ${t.account_id}=${values[1]})`); return rowsResult(await (lock?q.for("share"):q)); }); }
    lockReadyAssets(values: [
        ids: string[]
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.assets.id }).from(tables.assets).where(sql`${tables.assets.id}=ANY(${sql.param(values[0])}::text[]) AND ${tables.assets.status}='ready'`).orderBy(asc(tables.assets.id)).for("update"))); }
    insertCastCopy(values: [
        id: string,
        accountId: string,
        kind: string,
        name: string,
        content: string,
        publicationId: string
    ]) { return this.query(async orm => orm.insert(tables.personalWorks).values({ id: values[0], account_id: values[1], kind: values[2], name: values[3], content: sql`${sql.param(values[4])}`, source_publication_id: values[5] }).execute()); }
    insertWorkCopy(values: [
        id: string,
        accountId: string,
        kind: string,
        name: string,
        content: string,
        publicationId: string
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.personalWorks).values({ id: values[0], account_id: values[1], kind: values[2], name: values[3], content: sql`${sql.param(values[4])}`, source_publication_id: values[5] }).returning())); }
    async findPersonal(accountId: string, id: unknown, lock: boolean) { return this.query(async orm => { const t=tables.personalWorks; const q=orm.select().from(t).where(sql`${t.id}=${sql.param(id)} AND ${t.account_id}=${accountId}`); return (await (lock?q.for("update"):q))[0]; }); }
    async findPublication(accountId: string, id: unknown, lock: boolean) { return this.query(async orm => { const t=tables.sharedWorks; const q=orm.select().from(t).where(sql`${t.id}=${sql.param(id)} AND ${t.account_id}=${accountId}`); return (await (lock?q.for("update"):q))[0]; }); }
}
