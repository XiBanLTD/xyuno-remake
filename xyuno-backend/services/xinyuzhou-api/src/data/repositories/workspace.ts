import { and, asc, eq, getTableColumns, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient, QueryResultRow } from 'pg';
import { pgResult } from '../pg-results.js';
import { rowsResult } from '../orm.js';
import { accounts, migrationImports, migrationSnapshots, personalWorks, personas, conversations, conversationStates, messages, conversationSummaries, conversationMemories } from '../schema/tables.js';
import type { WorkspaceRepository } from '../../business/ports/workspace.js';
export class PgWorkspaceRepository implements WorkspaceRepository {
    private readonly orm;
    constructor(private readonly client: PoolClient) { this.orm=drizzle({client}); }
    private async run<T extends QueryResultRow>(statement: string, values: unknown[] = []) { const chunks = []; let start = 0; for (const match of statement.matchAll(/\$(\d+)/g)) {
        chunks.push(sql.raw(statement.slice(start, match.index)), sql `${sql.param(values[Number(match[1]) - 1])}`);
        start = match.index! + match[0].length;
    } chunks.push(sql.raw(statement.slice(start))); return pgResult(await drizzle(this.client).execute<T>(sql.join(chunks, sql.raw('')))); }
    async findImport(values: Parameters<WorkspaceRepository['findImport']>[0]) { return rowsResult(await this.orm.select().from(migrationImports).where(and(eq(migrationImports.account_id,values[0]),eq(migrationImports.source,values[1])))); }
    retainClientRef(table: Parameters<WorkspaceRepository['retainClientRef']>[0], values: Parameters<WorkspaceRepository['retainClientRef']>[1]) { return this.run("UPDATE __TABLE__ SET client_ref=$2 WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM __TABLE__ WHERE account_id=$3 AND client_ref=$2)".replaceAll('__TABLE__', table), values); }
    snapshot(values: Parameters<WorkspaceRepository['snapshot']>[0]) { return this.orm.insert(migrationSnapshots).values({account_id:values[0],source:values[1],source_digest:values[2],snapshot:sql`${sql.param(values[3])}`}); }
    insertWork(values: Parameters<WorkspaceRepository['insertWork']>[0]) { return this.orm.insert(personalWorks).values({id:values[0],account_id:values[1],kind:values[2],name:values[3],content:sql`${sql.param(values[4])}`}); }
    insertPersona(values: Parameters<WorkspaceRepository['insertPersona']>[0]) { return this.orm.insert(personas).values({id:values[0],account_id:values[1],name:values[2],description:values[3]}); }
    async findWork(values: Parameters<WorkspaceRepository['findWork']>[0]) { return rowsResult(await this.orm.select().from(personalWorks).where(eq(personalWorks.id,values[0]))); }
    insertConversation(values: Parameters<WorkspaceRepository['insertConversation']>[0]) { return this.orm.insert(conversations).values({id:values[0],account_id:values[1],work_id:values[2],title:values[3],kind:values[4],work_snapshot:sql`${sql.param(values[5])}`,persona_snapshot:sql`${sql.param(values[6])}`,configuration_id:values[7]}); }
    insertState(values: Parameters<WorkspaceRepository['insertState']>[0]) { return this.orm.insert(conversationStates).values({conversation_id:values[0],data:sql`${sql.param(values[1])}`}); }
    insertMessage(values: Parameters<WorkspaceRepository['insertMessage']>[0]) { return this.orm.insert(messages).values({id:values[0],conversation_id:values[1],seq:values[2],role:values[3],content:values[4],request_id:values[5],state_snapshot:sql`${sql.param(values[6])}`,active:values[7]}); }
    updateState(values: Parameters<WorkspaceRepository['updateState']>[0]) { return this.orm.update(conversationStates).set({data:sql`${sql.param(values[1])}`}).where(eq(conversationStates.conversation_id,values[0])); }
    updateSequence(values: Parameters<WorkspaceRepository['updateSequence']>[0]) { return this.orm.update(conversations).set({next_seq:values[1]}).where(eq(conversations.id,values[0])); }
    insertSummary(values: Parameters<WorkspaceRepository['insertSummary']>[0]) { return this.orm.insert(conversationSummaries).values({conversation_id:values[0],text:values[1],covered_through_seq:values[2],source_revision:0}); }
    insertMemory(values: Parameters<WorkspaceRepository['insertMemory']>[0]) { return this.orm.insert(conversationMemories).values({id:values[0],conversation_id:values[1],text:values[2],enabled:values[3],source_message_ids:sql`${sql.param(values[4])}`,origin:sql`${sql.param(values[5])}`}); }
    preserveAccount(values: Parameters<WorkspaceRepository['preserveAccount']>[0]) { return this.orm.update(accounts).set({display:sql`CASE WHEN ${accounts.display}='{}'::jsonb THEN ${sql.param(values[1])}::jsonb ELSE ${accounts.display} END`,preferences:sql`CASE WHEN ${accounts.preferences}='{}'::jsonb THEN ${sql.param(values[2])}::jsonb ELSE ${accounts.preferences} END`,revision:sql`${accounts.revision}+1`}).where(eq(accounts.id,values[0])); }
    recordImport(values: Parameters<WorkspaceRepository['recordImport']>[0]) { return this.orm.insert(migrationImports).values({account_id:values[0],source:values[1],source_digest:values[2],report:sql`${sql.param(values[3])}`}); }
    snapshotRead() { return this.run("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"); }
    async exportAccount(values: Parameters<WorkspaceRepository['exportAccount']>[0]) { return rowsResult(await this.orm.select({account_id:accounts.id,display:accounts.display,preferences:accounts.preferences,revision:accounts.revision}).from(accounts).where(eq(accounts.id,values[0]))); }
    async exportWorks(values: Parameters<WorkspaceRepository['exportWorks']>[0]) { return rowsResult(await this.orm.select().from(personalWorks).where(eq(personalWorks.account_id,values[0])).orderBy(asc(personalWorks.id))); }
    async exportPersonas(values: Parameters<WorkspaceRepository['exportPersonas']>[0]) { return rowsResult(await this.orm.select().from(personas).where(eq(personas.account_id,values[0])).orderBy(asc(personas.id))); }
    exportConversations(values: Parameters<WorkspaceRepository['exportConversations']>[0]) { return this.run<Awaited<ReturnType<WorkspaceRepository['exportConversations']>> extends {
        rows: (infer T)[];
    } ? T & QueryResultRow : QueryResultRow>("SELECT v.*,\n      (SELECT to_jsonb(s) FROM conversation_summaries s WHERE s.conversation_id=v.id) AS summary\n      FROM conversations v WHERE v.account_id=$1 ORDER BY v.id", values); }
    async exportMessages(values: Parameters<WorkspaceRepository['exportMessages']>[0]) { return rowsResult(await this.orm.select(getTableColumns(messages)).from(messages).innerJoin(conversations,eq(conversations.id,messages.conversation_id)).where(and(eq(conversations.account_id,values[0]),eq(messages.active,true))).orderBy(asc(messages.conversation_id),asc(messages.seq))); }
    async exportMemories(values: Parameters<WorkspaceRepository['exportMemories']>[0]) { return rowsResult(await this.orm.select(getTableColumns(conversationMemories)).from(conversationMemories).innerJoin(conversations,eq(conversations.id,conversationMemories.conversation_id)).where(eq(conversations.account_id,values[0])).orderBy(asc(conversationMemories.conversation_id),asc(conversationMemories.id))); }
}
