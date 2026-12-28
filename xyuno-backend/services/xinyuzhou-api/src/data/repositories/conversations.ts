import * as tables from '../schema/tables.js';
import { withOrm, rowsResult } from '../orm.js';
import { asc, desc, getTableColumns } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { pgResult } from '../pg-results.js';
import type * as Models from '../../business/ports/conversations.js';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { Database, databaseError } from '../database.js';
function statement(source: string, values: readonly unknown[]): SQL {
    return sql.join(source.split(/(\$\d+)/g).map(piece => /^\$\d+$/.test(piece) ? sql `${sql.param(values[Number(piece.slice(1)) - 1])}` : sql.raw(piece)), sql.raw(''));
}
export class PgConversationsRepository implements Models.ConversationsRepository {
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
    activeJobs(values: [
        id: string,
        queueBehindAutomatic: boolean
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ id: tables.generationJobs.id }).from(tables.generationJobs).where(sql`${tables.generationJobs.conversation_id}=${sql.param(values[0])} AND ${tables.generationJobs.status} IN ('pending','running')
    AND NOT (${tables.generationJobs.kind}='close' AND (${tables.generationJobs.status}='pending' OR ${sql.param(values[1])}::boolean) AND COALESCE(${tables.generationJobs.input}->>'automatic'='true',false))`).limit(1)));
    }
    deleteSummary(values: [
        id: string
    ]) { return this.query(async orm => orm.delete(tables.conversationSummaries).where(sql`${tables.conversationSummaries.conversation_id}=${sql.param(values[0])}`).execute()); }
    touch(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.conversations).set({ revision: sql`${tables.conversations.revision}+1`, updated_at: sql`now()` }).where(sql`${tables.conversations.id}=${sql.param(values[0])}`).returning())); }
    deleteAppearanceReferences(values: [
        accountId: string,
        resourceId: string
    ]) { return this.query(async orm => orm.delete(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='conversation' AND ${tables.assetReferences.resource_id}=${sql.param(values[1])}`).execute()); }
    updateAppearance(values: [
        id: string,
        appearance: string
    ]) {
        return this.query(async orm => rowsResult(await orm.update(tables.conversations).set({ appearance: sql`${sql.param(values[1])}`, appearance_revision: sql`${tables.conversations.appearance_revision}+1` }).where(sql`${tables.conversations.id}=${sql.param(values[0])}`).returning({ appearance: tables.conversations.appearance, appearance_revision: tables.conversations.appearance_revision })));
    }
    recentTasks(values: [
        id: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ id: tables.generationJobs.id, request_id: tables.generationJobs.request_id, kind: tables.generationJobs.kind, status: tables.generationJobs.status, result: tables.generationJobs.result, error: tables.generationJobs.error }).from(tables.generationJobs).where(sql`${tables.generationJobs.conversation_id}=${sql.param(values[0])} AND NOT COALESCE(${tables.generationJobs.input}->>'automatic'='true',false)`).orderBy(desc(tables.generationJobs.created_at)).limit(20)));
    }
    summary(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.conversationSummaries).where(sql`${tables.conversationSummaries.conversation_id}=${sql.param(values[0])}`))); }
    screenCandidates(values: [
        id: string,
        anchorId: string
    ]) {
        return this.query(async orm => rowsResult(await orm.select({ id: tables.messageCandidates.id, anchor_message_id: tables.messageCandidates.anchor_message_id, content: tables.messageCandidates.content, created_at: tables.messageCandidates.created_at }).from(tables.messageCandidates).where(sql`${tables.messageCandidates.conversation_id}=${sql.param(values[0])} AND ${tables.messageCandidates.anchor_message_id}=${sql.param(values[1])}`).orderBy(asc(tables.messageCandidates.created_at), asc(tables.messageCandidates.id))));
    }
    list(values: [
        accountId: string,
        cursor: string,
        limit: number
    ]) {
        return this.run<Models.Conversation>(statement(`SELECT v.*,EXISTS(SELECT 1 FROM messages m WHERE m.conversation_id=v.id AND m.active=true AND m.role='assistant'
            AND m.seq>COALESCE((SELECT r.through_seq FROM conversation_reads r WHERE r.account_id=$1 AND r.conversation_id=v.id),0)) AS unread,
            (SELECT jsonb_agg(to_jsonb(m) ORDER BY seq) FROM
              (SELECT * FROM messages WHERE conversation_id=v.id AND active ORDER BY seq DESC LIMIT 3) m) AS recent_messages,
            (SELECT to_jsonb(s) FROM conversation_summaries s WHERE s.conversation_id=v.id) AS summary,
            (SELECT jsonb_build_object('id',j.id,'request_id',j.request_id,'kind',j.kind,'status',j.status,'result',j.result,'error',j.error)
              FROM generation_jobs j WHERE j.conversation_id=v.id AND NOT COALESCE(j.input->>'automatic'='true',false)
              ORDER BY j.created_at DESC LIMIT 1) AS last_task,
            (SELECT jsonb_build_object('id',j.id,'request_id',j.request_id,'kind',j.kind,'status',j.status)
              FROM generation_jobs j WHERE j.conversation_id=v.id AND j.status IN ('pending','running')
              AND NOT COALESCE(j.input->>'automatic'='true',false) ORDER BY j.created_at DESC LIMIT 1) AS active_task
            FROM conversations v WHERE v.account_id=$1 AND v.id>$2 ORDER BY v.id LIMIT $3`, values));
    }
    personalExists(values: [
        workId: string,
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.personalWorks).where(sql`${tables.personalWorks.id}=${sql.param(values[0])} AND ${tables.personalWorks.account_id}=${sql.param(values[1])}`))); }
    playerPreferences(values: [
        accountId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ preferences: tables.accounts.preferences }).from(tables.accounts).where(sql`${tables.accounts.id}=${sql.param(values[0])}`))); }
    create(values: [
        id: string,
        accountId: string,
        workId: unknown,
        title: string,
        kind: string,
        work: string,
        persona: string,
        configuration: string,
        model: string,
        nextSeq: number,
        clientRef: string | null,
        playerDefaults: string,
        chatOptions: string
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.conversations).values({ id: values[0], account_id: values[1], work_id: sql`${sql.param(values[2])}`, title: values[3], kind: values[4], work_snapshot: sql`${sql.param(values[5])}`, persona_snapshot: sql`${sql.param(values[6])}`, configuration_id: values[7], model: values[8], next_seq: values[9], client_ref: values[10], player_defaults: sql`${sql.param(values[11])}`, chat_options: sql`${sql.param(values[12])}` }).returning()));
    }
    setInitialAppearance(values: [
        id: string,
        appearance: string
    ]) { return this.query(async orm => orm.update(tables.conversations).set({ appearance: sql`${sql.param(values[1])}` }).where(sql`${tables.conversations.id}=${sql.param(values[0])}`).execute()); }
    insertOpening(values: [
        id: string,
        conversationId: string,
        opening: string,
        state: string
    ]) { return this.query(async orm => orm.insert(tables.messages).values({ id: values[0], conversation_id: values[1], seq: sql`1`, role: sql`'assistant'`, content: values[2], state_snapshot: sql`${sql.param(values[3])}` }).execute()); }
    insertState(values: [
        id: string,
        state: string
    ]) { return this.query(async orm => orm.insert(tables.conversationStates).values({ conversation_id: values[0], data: sql`${sql.param(values[1])}` }).execute()); }
    state(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.conversationStates).where(sql`${tables.conversationStates.conversation_id}=${sql.param(values[0])}`))); }
    updateAppliedState(values: [
        id: string,
        state: string
    ]) { return this.query(async orm => orm.update(tables.conversationStates).set({ data: sql`${sql.param(values[1])}`, revision: sql`${tables.conversationStates.revision}+1` }).where(sql`${tables.conversationStates.conversation_id}=${sql.param(values[0])}`).execute()); }
    stateData(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ data: tables.conversationStates.data }).from(tables.conversationStates).where(sql`${tables.conversationStates.conversation_id}=${sql.param(values[0])}`))); }
    enabledMemories(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.conversationMemories).where(sql`${tables.conversationMemories.conversation_id}=${sql.param(values[0])} AND ${tables.conversationMemories.enabled}`))); }
    updateSettings(values: [
        id: string,
        title: string,
        configuration: string,
        persona: string,
        work: string,
        model: string,
        chatOptions: string
    ]) { return this.query(async orm => orm.update(tables.conversations).set({ title: values[1], configuration_id: values[2], persona_snapshot: sql`${sql.param(values[3])}`, work_snapshot: sql`${sql.param(values[4])}`, model: values[5], chat_options: sql`${sql.param(values[6])}` }).where(sql`${tables.conversations.id}=${sql.param(values[0])}`).execute()); }
    deleteResourceReferences(values: [
        accountId: string,
        conversationId: string
    ]) { return this.query(async orm => orm.delete(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ((${tables.assetReferences.kind}='conversation' AND ${tables.assetReferences.resource_id} IN (${sql.param(values[1])},'appearance:' || ${sql.param(values[1])})) OR (${tables.assetReferences.kind}='save' AND ${tables.assetReferences.resource_id} IN (SELECT id FROM conversation_saves WHERE conversation_id=${sql.param(values[1])})))`).execute()); }
    remove(values: [
        id: string,
        accountId: string
    ]) { return this.query(async orm => orm.delete(tables.conversations).where(sql`${tables.conversations.id}=${sql.param(values[0])} AND ${tables.conversations.account_id}=${sql.param(values[1])}`).execute()); }
    messagePage(values: [
        id: string,
        boundary: number,
        limit: number
    ], backwards: boolean) {
        return (backwards ? this.query(async orm => rowsResult(await orm.select().from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active} AND ${tables.messages.seq}<${sql.param(values[1])}`).orderBy(desc(tables.messages.seq)).limit(values[2]))) : this.query(async orm => rowsResult(await orm.select().from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active} AND ${tables.messages.seq}>${sql.param(values[1])}`).orderBy(asc(tables.messages.seq)).limit(values[2]))));
    }
    memories(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.conversationMemories).where(sql`${tables.conversationMemories.conversation_id}=${sql.param(values[0])}`).orderBy(asc(tables.conversationMemories.id)))); }
    memoryPage(values: [
        conversationId: string,
        after: string | null,
        limit: number
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.conversationMemories).where(sql`${tables.conversationMemories.conversation_id}=${sql.param(values[0])}${values[1] === null ? sql`` : sql` AND ${tables.conversationMemories.id}>${sql.param(values[1])}`}`).orderBy(asc(tables.conversationMemories.id)).limit(values[2]))); }
    lockMemory(values: [
        id: string,
        conversationId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.conversationMemories).where(sql`${tables.conversationMemories.id}=${sql.param(values[0])} AND ${tables.conversationMemories.conversation_id}=${sql.param(values[1])}`).for("update"))); }
    deleteMemory(values: [
        id: string | null
    ]) { return this.query(async orm => orm.delete(tables.conversationMemories).where(sql`${tables.conversationMemories.id}=${sql.param(values[0])}`).execute()); }
    activeMessageIds(values: [
        id: string,
        sources: string[]
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.messages.id }).from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active} AND ${tables.messages.id}=ANY(${sql.param(values[1])}::text[])`))); }
    saveMemory(values: [
        id: string,
        conversationId: string,
        text: string,
        enabled: boolean,
        sources: string,
        clientRef: string | null
    ]) {
        return this.query(async orm => rowsResult(await orm.insert(tables.conversationMemories).values({ id: values[0], conversation_id: values[1], text: values[2], enabled: values[3], source_message_ids: sql`${sql.param(values[4])}`, client_ref: values[5] }).onConflictDoUpdate({ target: [tables.conversationMemories.id], set: { text: sql`EXCLUDED.text`, enabled: sql`EXCLUDED.enabled`, source_message_ids: sql`EXCLUDED.source_message_ids`, revision: sql`conversation_memories.revision+1`, updated_at: sql`now()` } }).returning()));
    }
    saveState(values: [
        id: string,
        data: string
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.conversationStates).set({ data: sql`${sql.param(values[1])}`, invalidated: sql`false`, saved_at: sql`now()`, revision: sql`${tables.conversationStates.revision}+1` }).where(sql`${tables.conversationStates.conversation_id}=${sql.param(values[0])}`).returning())); }
    saveStats(values: [
        id: string
    ]) {
        return this.run<Models.ConversationSaveStats>(statement(`
      WITH recent AS (
        SELECT id,conversation_id,name,created_at,snapshot->'messages' AS message_ids, count(*) OVER()::int AS total_count
        FROM conversation_saves WHERE conversation_id=$1 ORDER BY created_at DESC,id DESC LIMIT 20
      ), active_turns AS (
        SELECT count(*)::int AS total FROM messages WHERE conversation_id=$1 AND active AND role='user'
      )
      SELECT s.id,s.conversation_id,s.name,s.created_at,s.total_count,
        stats.turns, stats.branches, (a.total-stats.retained_turns)::int AS later_turns
      FROM recent s CROSS JOIN active_turns a CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE m.role='user')::int AS turns,
          count(*) FILTER (WHERE m.role='user' AND m.active)::int AS retained_turns,
          count(*) FILTER (WHERE m.role='user' AND EXISTS (
            SELECT 1 FROM message_candidates mc WHERE mc.conversation_id=$1
            AND mc.anchor_message_id=m.id AND mc.created_at<=s.created_at
          ))::int AS branches
        FROM messages m WHERE m.conversation_id=$1
          AND m.id IN (SELECT jsonb_array_elements_text(COALESCE(s.message_ids,'[]'::jsonb)))
      ) stats ORDER BY s.created_at DESC,s.id DESC`, values));
    }
    saveCount(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ total: sql<number>`count(*)::int`.as("total") }).from(tables.conversationSaves).where(sql`${tables.conversationSaves.conversation_id}=${sql.param(values[0])}`))); }
    activeMessageContents(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ id: tables.messages.id, content: tables.messages.content }).from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active}`).orderBy(asc(tables.messages.seq)))); }
    conversationAssetIds(values: [
        accountId: string,
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ asset_id: tables.assetReferences.asset_id }).from(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='conversation' AND ${tables.assetReferences.resource_id}=${sql.param(values[1])}`))); }
    insertSave(values: [
        id: string,
        conversationId: string,
        name: string,
        snapshot: string
    ]) { return this.query(async orm => rowsResult(await orm.insert(tables.conversationSaves).values({ id: values[0], conversation_id: values[1], name: values[2], snapshot: sql`${sql.param(values[3])}` }).returning({ id: tables.conversationSaves.id, conversation_id: tables.conversationSaves.conversation_id, name: tables.conversationSaves.name, created_at: tables.conversationSaves.created_at }))); }
    deleteSave(values: [
        id: string,
        conversationId: string
    ]) { return this.query(async orm => rowsResult(await orm.delete(tables.conversationSaves).where(sql`${tables.conversationSaves.id}=${sql.param(values[0])} AND ${tables.conversationSaves.conversation_id}=${sql.param(values[1])}`).returning({ id: tables.conversationSaves.id }))); }
    deleteSaveReferences(values: [
        accountId: string,
        id: string
    ]) { return this.query(async orm => orm.delete(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='save' AND ${tables.assetReferences.resource_id}=${sql.param(values[1])}`).execute()); }
    save(values: [
        id: string,
        conversationId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.conversationSaves).where(sql`${tables.conversationSaves.id}=${sql.param(values[0])} AND ${tables.conversationSaves.conversation_id}=${sql.param(values[1])}`))); }
    summaryMessages(values: [
        id: string,
        seq: number,
        messages: string[]
    ]) { return this.query(async orm => rowsResult(await orm.select({ "?column?": sql<number>`1` }).from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.seq}=${sql.param(values[1])} AND ${tables.messages.id}=ANY(${sql.param(values[2])}::text[])`))); }
    saveAssetIds(values: [
        accountId: string,
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ asset_id: tables.assetReferences.asset_id }).from(tables.assetReferences).where(sql`${tables.assetReferences.account_id}=${sql.param(values[0])} AND ${tables.assetReferences.kind}='save' AND ${tables.assetReferences.resource_id}=${sql.param(values[1])}`))); }
    restoreActiveMessages(values: [
        id: string,
        messages: string[]
    ]) { return this.query(async orm => orm.update(tables.messages).set({ active: sql`(${tables.messages.id}=ANY(${sql.param(values[1])}::text[]))` }).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])}`).execute()); }
    deleteMemories(values: [
        id: string
    ]) { return this.query(async orm => orm.delete(tables.conversationMemories).where(sql`${tables.conversationMemories.conversation_id}=${sql.param(values[0])}`).execute()); }
    restoreMemory(values: [
        id: string,
        conversationId: string,
        text: string,
        sources: string,
        enabled: boolean,
        revision: number,
        origin: string,
        clientRef: string | null
    ]) { return this.query(async orm => orm.insert(tables.conversationMemories).values({ id: values[0], conversation_id: values[1], text: values[2], source_message_ids: sql`${sql.param(values[3])}`, enabled: values[4], revision: values[5], origin: sql`${sql.param(values[6])}`, client_ref: values[7] }).execute()); }
    restoreState(values: [
        id: string,
        data: string,
        invalidated: boolean,
        savedAt: Date | string | null
    ]) { return this.query(async orm => orm.update(tables.conversationStates).set({ data: sql`${sql.param(values[1])}`, invalidated: values[2], saved_at: sql`${sql.param(values[3])}`, revision: sql`${tables.conversationStates.revision}+1` }).where(sql`${tables.conversationStates.conversation_id}=${sql.param(values[0])}`).execute()); }
    restoreSettings(values: [
        id: string,
        work: string,
        persona: string,
        configuration: string
    ]) { return this.query(async orm => orm.update(tables.conversations).set({ work_snapshot: sql`${sql.param(values[1])}`, persona_snapshot: sql`${sql.param(values[2])}`, configuration_id: values[3] }).where(sql`${tables.conversations.id}=${sql.param(values[0])}`).execute()); }
    insertSummary(values: [
        id: string,
        text: string,
        covered: number,
        revision: number,
        notice: string | null | undefined,
        compression: string | null,
        reason: string | null
    ]) {
        return this.query(async orm => orm.insert(tables.conversationSummaries).values({ conversation_id: values[0], text: values[1], covered_through_seq: values[2], source_revision: values[3], memory_notice_id: sql`${sql.param(values[4])}`, compression_notice_id: values[5], memory_notice_reason: values[6] }).execute());
    }
    candidatePage(values: [
        conversationId: string,
        cursor: string | null,
        limit: number
    ]) {
        // Newest first, one extra row for the caller; hidden (inactive-anchor) candidates never count. The boundary row is read by id only.
        const candidate = alias(tables.messageCandidates, "candidate"), source = alias(tables.messages, "source");
        const older = values[1] === null ? sql`TRUE`
            : sql`(${candidate.created_at},${candidate.id}) < (SELECT b.created_at,b.id FROM message_candidates b WHERE b.id=${sql.param(values[1])} AND b.conversation_id=${sql.param(values[0])})`;
        return this.query(async orm => rowsResult(await orm.select(getTableColumns(candidate)).from(candidate).innerJoin(source, sql`${source.id}=${candidate.anchor_message_id}`)
            .where(sql`${candidate.conversation_id}=${sql.param(values[0])} AND ${source.active} AND ${older}`).orderBy(desc(candidate.created_at), desc(candidate.id)).limit(values[2])));
    }
    candidateExists(values: [
        conversationId: string,
        id: string
    ]) { return this.query(async orm => (await orm.select({ id: tables.messageCandidates.id }).from(tables.messageCandidates).where(sql`${tables.messageCandidates.id}=${sql.param(values[1])} AND ${tables.messageCandidates.conversation_id}=${sql.param(values[0])}`)).length > 0); }
    candidate(values: [
        id: string,
        conversationId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.messageCandidates).where(sql`${tables.messageCandidates.id}=${sql.param(values[0])} AND ${tables.messageCandidates.conversation_id}=${sql.param(values[1])}`))); }
    recentMessages(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active}`).orderBy(desc(tables.messages.seq)).limit(2))); }
    candidateSource(values: [
        id: string,
        accountId: string,
        conversationId: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ request_id: tables.generationJobs.request_id, source_revision: tables.generationJobs.source_revision, result: tables.generationJobs.result }).from(tables.generationJobs).where(sql`${tables.generationJobs.id}=${sql.param(values[0])} AND ${tables.generationJobs.account_id}=${sql.param(values[1])} AND ${tables.generationJobs.conversation_id}=${sql.param(values[2])}`))); }
    deactivateMessage(values: [
        id: string
    ]) { return this.query(async orm => orm.update(tables.messages).set({ active: sql`false` }).where(sql`${tables.messages.id}=${sql.param(values[0])}`).execute()); }
    insertCandidateMessage(values: [
        id: string,
        conversationId: string,
        seq: number,
        content: string,
        requestId: string | null,
        state: string,
        generationRequestId: string | null
    ]) { return this.query(async orm => orm.insert(tables.messages).values({ id: values[0], conversation_id: values[1], seq: values[2], role: sql`'assistant'`, content: values[3], request_id: values[4], state_snapshot: sql`${sql.param(values[5])}`, generation_request_id: values[6] }).execute()); }
    advanceSequence(values: [
        id: string
    ]) { return this.query(async orm => orm.update(tables.conversations).set({ next_seq: sql`${tables.conversations.next_seq}+1` }).where(sql`${tables.conversations.id}=${sql.param(values[0])}`).execute()); }
    disableMemoryForMessage(values: [
        id: string,
        messageId: string
    ]) { return this.query(async orm => orm.update(tables.conversationMemories).set({ enabled: sql`false`, revision: sql`${tables.conversationMemories.revision}+1` }).where(sql`${tables.conversationMemories.conversation_id}=${sql.param(values[0])} AND ${tables.conversationMemories.source_message_ids} ? ${sql.param(values[1])}`).execute()); }
    setLiveState(values: [
        id: string,
        state: string
    ]) { return this.query(async orm => orm.update(tables.conversationStates).set({ data: sql`${sql.param(values[1])}`, invalidated: sql`false`, revision: sql`${tables.conversationStates.revision}+1` }).where(sql`${tables.conversationStates.conversation_id}=${sql.param(values[0])}`).execute()); }
    summaryBoundary(values: [
        id: string
    ]) { return this.query(async orm => rowsResult(await orm.select({ covered_through_seq: tables.conversationSummaries.covered_through_seq }).from(tables.conversationSummaries).where(sql`${tables.conversationSummaries.conversation_id}=${sql.param(values[0])}`))); }
    advanceProfileWatermark(values: [
        id: string,
        covered: number
    ]) {
        return this.query(async orm => orm.insert(tables.profileWatermarks).values({ conversation_id: values[0], covered_through_seq: values[1] }).onConflictDoUpdate({ target: [tables.profileWatermarks.conversation_id], set: { covered_through_seq: sql`GREATEST(profile_watermarks.covered_through_seq,EXCLUDED.covered_through_seq)` } }).execute());
    }
    activeMessage(values: [
        id: unknown,
        conversationId: string
    ]) { return this.query(async orm => rowsResult(await orm.select().from(tables.messages).where(sql`${tables.messages.id}=${sql.param(values[0])} AND ${tables.messages.conversation_id}=${sql.param(values[1])} AND ${tables.messages.active}`))); }
    rollbackMessages(values: [
        id: string,
        seq: number
    ]) { return this.query(async orm => rowsResult(await orm.update(tables.messages).set({ active: sql`false` }).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active} AND ${tables.messages.seq}>=${sql.param(values[1])}`).returning({ id: tables.messages.id }))); }
    disableMemoriesForMessages(values: [
        id: string,
        messageIds: string[]
    ]) { return this.query(async orm => orm.update(tables.conversationMemories).set({ enabled: sql`false`, revision: sql`${tables.conversationMemories.revision}+1` }).where(sql`${tables.conversationMemories.conversation_id}=${sql.param(values[0])} AND ${tables.conversationMemories.source_message_ids} ?| ${sql.param(values[1])}::text[]`).execute()); }
    previousState(values: [
        id: string,
        seq: number
    ]) { return this.query(async orm => rowsResult(await orm.select({ state_snapshot: tables.messages.state_snapshot }).from(tables.messages).where(sql`${tables.messages.conversation_id}=${sql.param(values[0])} AND ${tables.messages.active} AND ${tables.messages.seq}<${sql.param(values[1])}`).orderBy(desc(tables.messages.seq)).limit(1))); }
    deleteOverlappingSummary(values: [
        id: string,
        seq: number
    ]) { return this.query(async orm => orm.delete(tables.conversationSummaries).where(sql`${tables.conversationSummaries.conversation_id}=${sql.param(values[0])} AND ${tables.conversationSummaries.covered_through_seq}>=${sql.param(values[1])}`).execute()); }
    async findOwned(accountId: string, id: unknown, lock: boolean) { return this.query(async orm=> {const t=tables.conversations; const q=orm.select().from(t).where(sql`${t.id}=${sql.param(id)} AND ${t.account_id}=${accountId}`); return (await (lock?q.for("update"):q))[0];}); }
    async findPersona(accountId: string, id: unknown, lock: boolean) { return this.query(async orm=> {const t=tables.personas; const q=orm.select().from(t).where(sql`${t.id}=${sql.param(id)} AND ${t.account_id}=${accountId}`); return (await (lock?q.for("update"):q))[0];}); }
    async findWork(accountId: string, id: unknown, lock: boolean) { return this.query(async orm=> {const t=tables.personalWorks; const q=orm.select().from(t).where(sql`${t.id}=${sql.param(id)} AND ${t.account_id}=${accountId}`); return (await (lock?q.for("update"):q))[0];}); }
}
