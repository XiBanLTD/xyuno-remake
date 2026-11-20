import { and, asc, eq, gt, lt } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import type { Database } from '../database.js';
import { withOrm } from '../orm.js';
import { sharedWorks, conversationSummaries, conversationMemories, accountProfiles, conversationStates, messages, migrationImports } from '../schema/tables.js';
import type { DiagnosticsRepository } from '../../business/ports/context-diagnostics.js';
export class PgResourcesRepository implements DiagnosticsRepository {
    constructor(private readonly connection: Database | PoolClient) { }
    publications(accountId: string, cursor: string, limit: number) {
        return withOrm(this.connection, async orm => orm.select().from(sharedWorks).where(and(eq(sharedWorks.account_id, accountId), gt(sharedWorks.id, cursor))).orderBy(asc(sharedWorks.id)).limit(limit));
    }
    summary(id: string) { return withOrm(this.connection, async orm => (await orm.select().from(conversationSummaries).where(eq(conversationSummaries.conversation_id, id)))[0]); }
    memories(id: string) { return withOrm(this.connection, async orm => orm.select().from(conversationMemories).where(and(eq(conversationMemories.conversation_id, id), eq(conversationMemories.enabled, true)))); }
    profile(accountId: string) { return withOrm(this.connection, async orm => orm.select().from(accountProfiles).where(and(eq(accountProfiles.account_id, accountId), eq(accountProfiles.status, 'confirmed')))); }
    state(id: string) { return withOrm(this.connection, async orm => (await orm.select({ data: conversationStates.data, invalidated: conversationStates.invalidated }).from(conversationStates).where(eq(conversationStates.conversation_id, id)))[0]); }
    history(id: string, after: number, before: number, limit: number) {
        return withOrm(this.connection, async orm => orm.select().from(messages).where(and(eq(messages.conversation_id, id), eq(messages.active, true), gt(messages.seq, after), lt(messages.seq, before))).orderBy(asc(messages.seq)).limit(limit));
    }
    migrationReport(accountId: string, source: string) { return withOrm(this.connection, async orm => (await orm.select({ report: migrationImports.report }).from(migrationImports).where(and(eq(migrationImports.account_id, accountId), eq(migrationImports.source, source))))[0]); }
}
