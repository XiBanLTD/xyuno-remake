// Bind unvalidated legacy inputs and pre-serialized JSON without a column encoder.
// Keep undefined as PostgreSQL NULL; typed values below are validated primitives only.
import { unsettledPaymentSql } from './payments.js';
import { contactPhones } from '../schema/contact-phones.js';
import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc, eq, getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { pgResult } from '../pg-results.js';
import { ticketMessageExists, ticketMessagePage } from './ticket-message-page.js';
import type { OperationsRepository, Creator, OperationPublication, Review, Report, Comment, ThreadMessage, Ticket, TicketMessage, PrivateResource } from '../../business/ports/product-operations.js';
function statement(source: string, values: readonly unknown[]): SQL { return sql.join(source.split(/(\$\d+)/g).map(part => /^\$\d+$/.test(part) ? sql `${sql.param(values[Number(part.slice(1)) - 1])}` : sql.raw(part)), sql.raw('')); }
const privateTables = { jobs: 'generation_jobs', conversations: 'conversations', works: 'personal_works', personas: 'personas', profileFacts: 'account_profiles', migrationSnapshots: 'migration_snapshots', migrationImports: 'migration_imports', legacyAssets: 'legacy_assets', likes: 'product_likes', safety: 'product_safety', events: 'product_events', eventReceipts: 'product_event_receipts', requestReplays: 'idempotency' };
export class PgOperationsRepository implements OperationsRepository {
    constructor(private readonly client: PoolClient) { }
    private query<T>(run: (orm: NodePgDatabase) => Promise<T>): Promise<T> { return withOrm(this.client, run); }
    private async run<T extends Record<string, unknown>>(query: SQL) { return pgResult(await drizzle({ client: this.client }).execute<T>(query)); }
    creatorApplications(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productCreators).where(sql`${tables.productCreators.account_id}=${sql.param(values[0])}`))); }
    lockCreator(values: [
        key: string
    ]) { return this.run<Record<string, unknown>>(statement('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', values)); }
    creatorForUpdate(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productCreators).where(sql`${tables.productCreators.account_id}=${sql.param(values[0])}`).for("update"))); }
    applyCreator(values: [
        id: string,
        accountId: string,
        statement: unknown
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.productCreators).values({ id: values[0], account_id: values[1], statement: sql`${sql.param(values[2])}`, status: sql`'pending'` }).onConflictDoUpdate({ target: [tables.productCreators.account_id], set: { statement: sql`${sql.param(values[2])}`, status: sql`'pending'`, reason: sql`''`, reviewed_by: sql`NULL`, updated_at: sql`now()` } }).returning()));
    }
    lockOwnedPublication(values: [
        id: unknown,
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.sharedWorks).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])} AND ${tables.sharedWorks.account_id}=${sql.param(values[1])}`).for("update"))); }
    pendingReviews(values: [
        id: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.productReviews.id }).from(tables.productReviews).where(sql`${tables.productReviews.publication_id}=${sql.param(values[0])} AND ${tables.productReviews.status}='pending'`).for("update"))); }
    cancelPreviousReview(values: [
        id: string
    ]) { return this.query(async orm => orm.update(tables.productReviews).set({ status: sql`'cancelled'`, reason: sql`'已提交新版本'`, decided_at: sql`now()` }).where(sql`${tables.productReviews.id}=${sql.param(values[0])}`).execute()); }
    removeReviewReferences(values: [
        accountId: string,
        id: string
    ]) { return this.query(async orm => orm.delete(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='publication' AND ${tables.assetReferences.resource_id}=${sql.param(values[1])}`).execute()); }
    insertReview(values: [
        id: string,
        accountId: string,
        workId: unknown,
        publicationId: unknown,
        sourceRevision: unknown,
        snapshot: string | undefined,
        visibility: string
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.productReviews).values({ id: values[0], account_id: values[1], work_id: sql`${sql.param(values[2])}`, publication_id: sql`${sql.param(values[3])}`, source_revision: sql`${sql.param(values[4])}`, snapshot: sql`${sql.param(values[5])}`, requested_visibility: values[6] }).returning()));
    }
    markPendingPublication(values: [
        id: unknown
    ]) { return this.query(async orm => orm.update(tables.sharedWorks).set({ moderation_status: sql`'pending'` }).where(sql`${tables.sharedWorks.id}=${sql.param(values[0])}`).execute()); }
    creatorApproved(values: [accountId: string]) { return this.run<{ approved: boolean }>(statement("SELECT EXISTS(SELECT 1 FROM product_creators WHERE account_id=$1 AND status='approved') AS approved", values)); }
    creatorReviewDirectory(values: [accountId: string, cursor: string, limit: number]) {
        return this.query(async orm => rowsResult(await orm.select({id:tables.productReviews.id,account_id:tables.productReviews.account_id,work_id:tables.productReviews.work_id,publication_id:tables.productReviews.publication_id,source_revision:tables.productReviews.source_revision,requested_visibility:tables.productReviews.requested_visibility,status:tables.productReviews.status,reason:tables.productReviews.reason,created_at:tables.productReviews.created_at,decided_at:tables.productReviews.decided_at}).from(tables.productReviews).where(sql`${tables.productReviews.account_id}=${values[0]} AND ${tables.productReviews.id}>${values[1]}`).orderBy(asc(tables.productReviews.id)).limit(values[2])));
    }
    creatorReviews(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productReviews).where(sql`${tables.productReviews.account_id}=${sql.param(values[0])} AND ${tables.productReviews.id}>${sql.param(values[1])}`).orderBy(asc(tables.productReviews.id)).limit(values[2]))); }
    reports(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.productReports.id, target_type: tables.productReports.target_type, target_id: tables.productReports.target_id, reason: tables.productReports.reason, status: tables.productReports.status, resolution: tables.productReports.resolution, created_at: tables.productReports.created_at }).from(tables.productReports).where(sql`${tables.productReports.account_id}=${sql.param(values[0])} AND ${tables.productReports.id}>${sql.param(values[1])}`).orderBy(asc(tables.productReports.id)).limit(values[2]))); }
    findComment(values: [
        id: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productComments).where(sql`${tables.productComments.id}=${sql.param(values[0])} AND ${tables.productComments.status}='active'`))); }
    findMessage(values: [
        id: unknown
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productThreadMessages).where(sql`${tables.productThreadMessages.id}=${sql.param(values[0])}`))); }
    createReport(values: [
        id: string,
        accountId: string,
        type: string,
        targetId: unknown,
        targetAccountId: string,
        reason: unknown
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productReports).values({ id: values[0], account_id: values[1], target_type: values[2], target_id: sql`${sql.param(values[3])}`, target_account_id: values[4], reason: sql`${sql.param(values[5])}` }).returning({ id: tables.productReports.id, target_type: tables.productReports.target_type, target_id: tables.productReports.target_id, status: tables.productReports.status, created_at: tables.productReports.created_at }))); }
    tickets(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productTickets).where(sql`${tables.productTickets.account_id}=${sql.param(values[0])} AND ${tables.productTickets.id}>${sql.param(values[1])}`).orderBy(asc(tables.productTickets.id)).limit(values[2]))); }
    async archiveTicket(id:string,newRound=false) {
        await this.run(statement('SELECT archive_support_review($1,NULL,$2)',[id,newRound]));
    }
    createTicket(values: [
        id: string,
        accountId: string,
        subject: unknown
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productTickets).values({ id: values[0], account_id: values[1], subject: sql`${sql.param(values[2])}` }).returning())); }
    createTicketMessage(values: [
        id: string,
        ticketId: string,
        accountId: string,
        text: unknown,
        attachments: string | undefined,
        context?: string | undefined
    ]) { return this.query(async orm => orm.insert(tables.productTicketMessages).values({ id: values[0], ticket_id: values[1], author_id: values[2], author_role: sql`'user'`, text: sql`${sql.param(values[3])}`, attachments: sql`${sql.param(values[4])}`, context: sql`${sql.param(values[5] ?? null)}::jsonb` }).execute()); }
    lockOwnedTicket(values: [
        id: string,
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productTickets).where(sql`${tables.productTickets.id}=${sql.param(values[0])} AND ${tables.productTickets.account_id}=${sql.param(values[1])}`).for("update"))); }
    ownedTicket(values: [
        id: string,
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.productTickets).where(sql`${tables.productTickets.id}=${sql.param(values[0])} AND ${tables.productTickets.account_id}=${sql.param(values[1])}`))); }
    setTicketStatus(values: [
        id: string,
        status: unknown
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productTickets).set({ status: sql`${sql.param(values[1])}`, updated_at: sql`now()` }).where(sql`${tables.productTickets.id}=${sql.param(values[0])}`).returning())); }
    ticketMessagePage(values: [
        ticketId: string,
        cursor: string | null,
        limit: number
    ]) { return this.query(async orm => rowsResult(await ticketMessagePage(orm, values))); }
    ticketMessageExists(values: [
        ticketId: string,
        id: string
    ]) { return this.query(orm => ticketMessageExists(orm, values)); }
    messageAttachment(values: [
        accountId: string,
        ticketId: string,
        messageId: string,
        assetId: string
    ]) {
        return this.run<{ id: string; object_key: string; width: number | null; height: number | null }>(statement(`SELECT a.id,a.object_key,a.width,a.height
      FROM product_tickets t JOIN product_ticket_messages m ON m.ticket_id=t.id
      JOIN asset_references r ON r.kind='support' AND r.account_id=t.account_id AND r.resource_id=m.id AND r.asset_id=$4
      JOIN assets a ON a.id=r.asset_id AND a.account_id=t.account_id AND a.status='ready'
      WHERE t.id=$2 AND t.account_id=$1 AND m.id=$3 AND m.attachments ? $4`, values));
    }
    createTicketReply(values: [
        id: string,
        ticketId: string,
        accountId: string,
        text: unknown,
        attachments: string | undefined,
        context?: string | undefined
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.productTicketMessages).values({ id: values[0], ticket_id: values[1], author_id: values[2], author_role: sql`'user'`, text: sql`${sql.param(values[3])}`, attachments: sql`${sql.param(values[4])}`, context: sql`${sql.param(values[5] ?? null)}::jsonb` }).returning())); }
    reopenTicket(values: [
        id: string
    ]) { return this.query(async orm => orm.update(tables.productTickets).set({ status: sql`'open'`, operator_read_at: sql`NULL`, updated_at: sql`now()` }).where(sql`${tables.productTickets.id}=${sql.param(values[0])}`).execute()); }
    lockDeactivatingAccount(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.accounts.id }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])} AND ${tables.accounts.product_status}<>'deleted'`).for("update"))); }
    busyGenerations(values: [
        accountId: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.generationJobs).where(sql`${tables.generationJobs.account_id}=${sql.param(values[0])} AND ${tables.generationJobs.status} IN ('pending','running')
        AND NOT (${tables.generationJobs.kind}='close' AND ${tables.generationJobs.status}='pending' AND COALESCE(${tables.generationJobs.input}->>'automatic'='true',false))`).limit(1)));
    }
    pendingMoney(values: [
        accountId: string
    ]) { return this.run<Record<string, unknown>>(statement("SELECT 1 FROM product_withdrawals WHERE account_id=$1 AND status='pending' UNION ALL SELECT 1 FROM product_earnings WHERE account_id=$1 AND status='pending' LIMIT 1", values)); }
    pendingPayments(values: [
        accountId: string
    ]) { return this.run<Record<string, unknown>>(statement(unsettledPaymentSql, values)); }
    closeUnissuedPayments(values: [
        accountId: string
    ]) { return this.run<Record<string, unknown>>(statement("UPDATE payment_attempts SET state='closed',closed_at=clock_timestamp(),due_at=NULL,last_result='account_deactivated' WHERE state='ready' AND order_id IN (SELECT id FROM product_orders WHERE account_id=$1 AND status='cancelled')", values)); }
    providerLeases(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.providerLeases).where(sql`${tables.providerLeases.account_id}=${sql.param(values[0])} AND ${tables.providerLeases.expires_at}>now()`).limit(1))); }
    async deactivateAccount(values: [
        accountId: string
    ]) {
        await this.query(orm => orm.delete(contactPhones).where(eq(contactPhones.account_id, values[0])).execute());
        return this.query(async orm => orm.update(tables.accounts).set({ product_status: sql`'deactivated'`, display: sql`'{}'`, preferences: sql`'{}'`, profile_settings: sql`'{"extraction_enabled":false,"injection_enabled":false}'`, revision: sql`${tables.accounts.revision}+1` }).where(sql`${tables.accounts.id}=${sql.param(values[0])}`).execute());
    }
    withdrawAccountPublications(values: [
        accountId: string
    ]) { return this.query(async orm => orm.update(tables.sharedWorks).set({ visibility: sql`'private'`, revision: sql`${tables.sharedWorks.revision}+1` }).where(sql`${tables.sharedWorks.account_id}=${sql.param(values[0])}`).execute()); }
    erasePosts(values: [
        accountId: string
    ]) { return this.query(async orm => orm.update(tables.productPosts).set({ status: sql`'deleted'`, text: sql`''` }).where(sql`${tables.productPosts.account_id}=${sql.param(values[0])}`).execute()); }
    eraseComments(values: [
        accountId: string
    ]) { return this.query(async orm => orm.update(tables.productComments).set({ status: sql`'deleted'`, text: sql`''`, mentions: sql`'[]'` }).where(sql`${tables.productComments.account_id}=${sql.param(values[0])}`).execute()); }
    removeRelations(values: [
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.productRelations).where(sql`${tables.productRelations.account_id}=${sql.param(values[0])} OR ${tables.productRelations.target_id}=${sql.param(values[0])}`).execute()); }
    leaveThreads(values: [
        accountId: string
    ]) { return this.query(async orm => orm.update(tables.productThreadMembers).set({ active: sql`false` }).where(sql`${tables.productThreadMembers.account_id}=${sql.param(values[0])}`).execute()); }
    ownedGroups(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.productThreads.id }).from(tables.productThreads).where(sql`${tables.productThreads.owner_id}=${sql.param(values[0])} AND ${tables.productThreads.kind}='group'`).orderBy(asc(tables.productThreads.id)).for("update"))); }
    nextGroupOwner(values: [
        accountId: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ account_id: alias(tables.productThreadMembers,"m").account_id }).from(alias(tables.productThreadMembers,"m")).innerJoin(alias(tables.accounts,"a"), sql`${alias(tables.accounts,"a").id}=${alias(tables.productThreadMembers,"m").account_id}`).where(sql`${alias(tables.productThreadMembers,"m").thread_id}=${sql.param(values[0])} AND ${alias(tables.productThreadMembers,"m").active}=true AND ${alias(tables.accounts,"a").product_status}='active'`).orderBy(sql`${alias(tables.productThreadMembers,"m").joined_at}`, sql`${alias(tables.productThreadMembers,"m").account_id}`).limit(1)));
    }
    transferGroup(values: [
        id: string,
        ownerId: string
    ]) { return this.query(async orm => orm.update(tables.productThreads).set({ owner_id: values[1] }).where(sql`${tables.productThreads.id}=${sql.param(values[0])}`).execute()); }
    deactivateGroup(values: [
        id: string
    ]) { return this.query(async orm => orm.update(tables.productThreadMembers).set({ active: sql`false` }).where(sql`${tables.productThreadMembers.thread_id}=${sql.param(values[0])}`).execute()); }
    removeCollections(values: [
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.productCollections).where(sql`${tables.productCollections.account_id}=${sql.param(values[0])}`).execute()); }
    removeAlbums(values: [
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.productAlbums).where(sql`${tables.productAlbums.account_id}=${sql.param(values[0])}`).execute()); }
    removeHistory(values: [
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.productHistory).where(sql`${tables.productHistory.account_id}=${sql.param(values[0])}`).execute()); }
    removeReadReceipts(values: [
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.productReadReceipts).where(sql`${tables.productReadReceipts.account_id}=${sql.param(values[0])}`).execute()); }
    removeLikeNotifications(values: [
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.productLikeNotifications).where(sql`${tables.productLikeNotifications.account_id}=${sql.param(values[0])} OR ${tables.productLikeNotifications.recipient_id}=${sql.param(values[0])}`).execute()); }
    removeBadgeGrants(values: [
        accountId: string
    ]) { return this.run<Record<string, unknown>>(statement('DELETE FROM product_badge_grants WHERE account_id=$1', values)); }
    removeCommentLikes(values: [
        accountId: string
    ]) { return this.run<Record<string, unknown>>(statement('DELETE FROM product_comment_likes WHERE account_id=$1', values)); }
    cancelOrders(values: [
        accountId: string
    ]) { return this.query(async orm => orm.update(tables.productOrders).set({ status: sql`'cancelled'` }).where(sql`${tables.productOrders.account_id}=${sql.param(values[0])} AND ${tables.productOrders.status}='pending'`).execute()); }
    disableCatalog(values: [
        accountId: string
    ]) { return this.query(async orm => orm.update(tables.productCatalog).set({ enabled: sql`false` }).where(sql`${tables.productCatalog.beneficiary_id}=${sql.param(values[0])}`).execute()); }
    cancelReviews(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.productReviews).set({ status: sql`'cancelled'`, reason: sql`'账号注销'`, decided_at: sql`now()` }).where(sql`${tables.productReviews.account_id}=${sql.param(values[0])} AND ${tables.productReviews.status}='pending'`).returning({ id: tables.productReviews.id }))); }
    erasePrivateResource(values: [
        accountId: string
    ], resource: PrivateResource) { const t={ jobs:tables.generationJobs, conversations:tables.conversations, works:tables.personalWorks, personas:tables.personas, profileFacts:tables.accountProfiles, migrationSnapshots:tables.migrationSnapshots, migrationImports:tables.migrationImports, legacyAssets:tables.legacyAssets, likes:tables.productLikes, safety:tables.productSafety, events:tables.productEvents, eventReceipts:tables.productEventReceipts, requestReplays:tables.idempotency }[resource]; return this.query(orm=>orm.delete(t).where(sql`${t.account_id}=${sql.param(values[0])}`).execute()); }
    removePrivateAssets(values: [
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind} IN ('upload','work','conversation','save','persona')`).execute()); }
    clearProviderResponses(values: [
        accountId: string
    ]) { return this.query(async orm => orm.update(tables.providerExecutions).set({ response: sql`NULL` }).where(sql`${tables.providerExecutions.account_id}=${sql.param(values[0])}`).execute()); }
    recordDeactivation(values: [
        id: string,
        accountId: string,
        tenant: string | undefined,
        action: string,
        details: string | undefined
    ]) { return this.query(async orm => orm.insert(tables.productOperations).values({ id: values[0], actor_id: values[1], tenant_id: sql`${sql.param(values[2])}`, action: values[3], resource_id: values[1], details: sql`${sql.param(values[4])}` }).execute()); }
}
